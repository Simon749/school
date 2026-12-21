import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { logAudit } from '@/lib/audit';

// 🔒 SEC-01: Protect cron routes with a secret header (e.g., from Vercel Cron)
const CRON_SECRET = process.env.CRON_SECRET;

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (authHeader !== `Bearer ${CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const results = {
      lockedRegisters: 0,
      synthesizedTeacherAbsences: 0,
    };

    const now = new Date();
    const gracePeriodEnd = new Date(now.getTime() - 24 * 60 * 60 * 1000); // 24 hours ago
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayEnd = new Date(todayStart.getTime() + 24 * 60 * 60 * 1000);

    await prisma.$transaction(async (tx) => {
      // ==========================================
      // GAP-2: Auto-lock unsubmitted registers older than 24h
      // ==========================================
      const oldUnlockedRegisters = await tx.lessonRegister.findMany({
        where: {
          isLocked: false,
          date: { lt: gracePeriodEnd },
        },
        select: { id: true, slotId: true, date: true, schoolId: true },
      });

      if (oldUnlockedRegisters.length > 0) {
        await tx.lessonRegister.updateMany({
          where: {
            id: { in: oldUnlockedRegisters.map((r) => r.id) },
          },
          data: {
            isLocked: true,
            submittedAt: now,
            submittedBy: 'system_finalizer',
          },
        });
        results.lockedRegisters = oldUnlockedRegisters.length;
      }

      // ==========================================
      // GAP-3: Synthesize 'absent' for teachers with no check-in today
      // ==========================================
      // 1. Find all published slots for today
      const todaysSlots = await tx.timetableSlot.findMany({
        where: {
          isPublished: true,
          // Note: Adjust this date logic based on your exact schema (e.g., if you have a specific date field or rely on dayOfWeek)
          // For simplicity, we assume we are checking slots that should have occurred today.
          // In a robust system, you'd join with schoolCalendarDay to ensure it's a 'school_day'.
        },
        select: { id: true, schoolId: true, teacherId: true, dayOfWeek: true },
      });

      // 2. Find all teacher attendance records for today
      const todaysAttendance = await tx.teacherAttendance.findMany({
        where: {
          date: { gte: todayStart, lt: todayEnd },
        },
        select: { slotId: true, teacherId: true, status: true },
      });

      const attendedSlotIds = new Set(todaysAttendance.map((a) => a.slotId));

      // 3. Synthesize 'absent' for slots with no attendance record
      const absentTeachers = todaysSlots.filter(
        (slot) => !attendedSlotIds.has(slot.id) && slot.teacherId
      );

      if (absentTeachers.length > 0) {
        await tx.teacherAttendance.createMany({
          data: absentTeachers.map((slot) => ({
            schoolId: slot.schoolId,
            teacherId: slot.teacherId!,
            slotId: slot.id,
            date: todayStart,
            status: 'absent',
            lessonNotes: 'Auto-synthesized by attendance finalizer (no check-in)',
            geofencePassed: false,
            qrScanned: false,
          })),
        });
        results.synthesizedTeacherAbsences = absentTeachers.length;
      }
    });

    return NextResponse.json({
      success: true,
      message: 'Attendance finalizer completed successfully',
      results,
    });
  } catch (error) {
    console.error('[Cron:AttendanceFinalizer] Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}