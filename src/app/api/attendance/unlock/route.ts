import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/auth/current-user';
import { logAudit, getRequestMetadata } from '@/lib/audit';
import { validateRegisterDate } from '@/lib/attendance/register-date';
import { getCalendarDay } from '@/lib/calendar';

export async function POST(req: NextRequest) {
  // 1. Require admin or deputy role
  const guard = await requireUser(['admin', 'deputy']);
  if (!guard.ok) return guard.response;
  const { user } = guard;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const { slotId, date } = body as { slotId: string; date: string };

  if (!slotId || !date) {
    return NextResponse.json({ error: 'slotId and date are required' }, { status: 400 });
  }

  // 2. Verify slot belongs to caller's school (SEC-11: Cross-tenant IDOR prevention)
  const slot = await prisma.timetableSlot.findFirst({
    where: { id: slotId, schoolId: user.schoolId },
    select: { id: true, dayOfWeek: true },
  });

  if (!slot) {
    return NextResponse.json({ error: 'Slot not found or not in your school' }, { status: 404 });
  }

  // 3. Validate date format and weekday alignment
  const checked = validateRegisterDate(date, slot.dayOfWeek);
  if (!checked.ok) {
    return NextResponse.json({ error: checked.error }, { status: 400 });
  }
  const attendanceDate = checked.date;

  // 4. Validate calendar day (must be a school_day)
  const calendarDay = await getCalendarDay(user.schoolId, attendanceDate);
  if (!calendarDay || calendarDay.dayType !== 'school_day') {
    return NextResponse.json({ error: 'Cannot unlock: not a school day' }, { status: 400 });
  }

  // 5. Unlock the register (upsert safely handles both existing and missing registers)
  await prisma.$transaction(async (tx) => {
    await tx.lessonRegister.upsert({
      where: { slotId_date: { slotId, date: attendanceDate } },
      update: { 
        isLocked: false, 
        unlockedBy: user.id,
        unlockedAt: new Date()
      },
      create: {
        schoolId: user.schoolId,
        slotId,
        date: attendanceDate,
        isLocked: false,
        unlockedBy: user.id,
        unlockedAt: new Date()
      },
    });

    // 6. Audit the unlock action
    await logAudit(
      {
        schoolId: user.schoolId,
        actorId: user.id,
        action: 'ATTENDANCE_REGISTER_UNLOCKED',
        tableName: 'lesson_registers',
        recordId: slotId,
        newData: { slotId, date: attendanceDate.toISOString(), unlockedBy: user.id },
        ...getRequestMetadata(req),
      },
      tx
    );
  });

  return NextResponse.json({ success: true, message: 'Register unlocked successfully' });
}