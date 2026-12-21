import { Worker, Job } from 'bullmq';
import { connection } from '@/lib/queue/connection';
import { prisma } from '@/lib/db';
import { notificationQueue } from '@/lib/queue';
import { getCalendarDay } from '@/lib/calendar';

// 1. Extract the processor logic into a testable, exported function
export async function processAttendanceJob(job: { data: any }) {
  const { type, payload } = job.data;

  if (type === 'teacher-check-in') {
    const {
      teacherId,
      schoolId,
      slotId,
      date,
      checkedInAt,
      checkInLat,
      checkInLng,
      geofencePassed,
      qrScanned,
      status,
      minutesLate,
      lessonNotes,
      locationTimestamp,
      locationAccuracy,
    } = payload;

    // ✅ ATT-05: Worker re-validation of geofence integrity (Defense in Depth)
    if (locationTimestamp) {
      const ts = typeof locationTimestamp === 'number' ? locationTimestamp : new Date(locationTimestamp).getTime();
      const ageMs = Date.now() - ts;
      if (ageMs > 5 * 60 * 1000) {
        throw new Error('LOCATION_TOO_OLD');
      }
    }

    if (locationAccuracy !== undefined && locationAccuracy > 50) {
      throw new Error('LOCATION_ACCURACY_TOO_LOW');
    }

    // PIPE-06 / R2-05: Re-validate school, teacher, slot, and calendar day at execution time
    const school = await prisma.school.findUnique({
      where: { id: schoolId, deletedAt: null },
    });
    if (!school) throw new Error(`School ${schoolId} not found or deleted`);

    const teacher = await prisma.teacher.findFirst({
      where: { id: teacherId, schoolId },
    });
    if (!teacher) throw new Error(`Teacher ${teacherId} not found in school ${schoolId}`);

    const slot = await prisma.timetableSlot.findFirst({
      where: { id: slotId, schoolId, isPublished: true },
      select: { secondPeriodId: true, learningArea: { select: { name: true } } },
    });
    if (!slot) throw new Error(`Slot ${slotId} not found, unpublished, or wrong school`);

    const calendarDay = await getCalendarDay(schoolId, new Date(date));
    if (!calendarDay || calendarDay.dayType !== 'school_day') {
      throw new Error(`Cannot process check-in: ${calendarDay?.dayType || 'non-school'} day`);
    }

    // ✅ ATT-12 FIX 1: Check for existing record to prevent silent overwrites
    const existingRecord = await prisma.teacherAttendance.findUnique({
      where: {
        teacherId_slotId_date: { teacherId, slotId, date: new Date(date) },
      },
    });

    if (existingRecord?.checkedInAt) {
      throw new Error('TEACHER_ALREADY_CHECKED_IN');
    }

    // ✅ ATT-12 FIX 2: Perform the upsert safely
    const record = await prisma.teacherAttendance.upsert({
      where: { teacherId_slotId_date: { teacherId, slotId, date: new Date(date) } },
      update: {
        checkedInAt: existingRecord?.checkedInAt || new Date(checkedInAt),
        checkInLat,
        checkInLng,
        geofencePassed,
        qrScanned,
        status,
        minutesLate,
        lessonNotes,
      },
      create: {
        schoolId,
        teacherId,
        slotId,
        date: new Date(date),
        checkedInAt: new Date(checkedInAt),
        checkInLat,
        checkInLng,
        geofencePassed,
        qrScanned,
        status,
        minutesLate,
        lessonNotes,
      },
    });

    // ✅ ATT-12 FIX 3: Double-lesson auto-cover
    if (slot.secondPeriodId) {
      await prisma.teacherAttendance.upsert({
        where: {
          teacherId_slotId_date: {
            teacherId,
            slotId: slot.secondPeriodId,
            date: new Date(date),
          },
        },
        update: {
          status: 'covered',
          lessonNotes: `Auto-covered via double lesson from slot ${slotId}`,
        },
        create: {
          schoolId,
          teacherId,
          slotId: slot.secondPeriodId,
          date: new Date(date),
          status: 'covered',
          lessonNotes: `Auto-covered via double lesson from slot ${slotId}`,
        },
      });
    }

    console.log(`[AttendanceWorker] Teacher ${teacherId} checked in → ${record.id}`);
    return record;
  }

  if (type === 'student-register') {
    const { schoolId, slotId, date, markedBy, entries } = payload;

    // R2-05: Re-validate slot and school
    const slot = await prisma.timetableSlot.findFirst({
      where: { id: slotId, schoolId },
      include: { learningArea: true },
    });
    if (!slot) throw new Error(`Slot ${slotId} not found in school ${schoolId}`);

    // R2-05: Re-validate calendar day
    const calendarDay = await getCalendarDay(schoolId, new Date(date));
    if (!calendarDay || calendarDay.dayType !== 'school_day') {
      throw new Error(`Cannot process register: ${calendarDay?.dayType || 'non-school'} day`);
    }

    // 1. Atomic DB update for attendance and locking the register
    const results = await prisma.$transaction([
      ...entries.map((entry: { studentId: string; status: string; absenceReason?: string }) =>
        prisma.studentLessonAttendance.upsert({
          where: {
            studentId_slotId_date: {
              studentId: entry.studentId,
              slotId,
              date: new Date(date),
            },
          },
          update: {
            status: entry.status,
            absenceReason: entry.absenceReason || null,
            markedBy,
          },
          create: {
            schoolId,
            studentId: entry.studentId,
            slotId,
            date: new Date(date),
            status: entry.status,
            absenceReason: entry.absenceReason || null,
            markedBy,
          },
        })
      ),
      prisma.lessonRegister.upsert({
        where: { slotId_date: { slotId, date: new Date(date) } },
        update: {
          isLocked: true,
          submittedAt: new Date(),
          submittedBy: markedBy,
        },
        create: {
          schoolId,
          slotId,
          date: new Date(date),
          isLocked: true,
          submittedAt: new Date(),
          submittedBy: markedBy,
        },
      }),
    ]);

    // 2. Process queue operations OUTSIDE the transaction to avoid holding DB locks
    for (const entry of entries) {
      if (entry.status !== 'absent') continue;
      const reason = entry.absenceReason || 'unknown';
      if (reason !== 'unknown') continue;

      const parent = await prisma.user.findFirst({
        where: {
          isActive: true,
          deletedAt: null,
          guardians: { some: { studentId: entry.studentId, isPrimary: true, isActive: true } },
        },
        select: { id: true },
      });

      if (parent) {
        const notifyJob = await notificationQueue.add(
          'absence-alert',
          {
            userId: parent.id,
            type: 'attendance',
            title: 'Absence Alert',
            body: `Your child was absent from ${slot.learningArea?.name || 'Lesson'}. Reason: Unknown.`,
            data: {
              studentId: entry.studentId,
              date,
              url: `/parent/${entry.studentId}/attendance`,
            },
          },
          { delay: 15 * 60 * 1000, jobId: `absence-${entry.studentId}-${slotId}-${date}` }
        );

        // Update the record with the notification job ID after the transaction
        const record = await prisma.studentLessonAttendance.findUnique({
          where: {
            studentId_slotId_date: {
              studentId: entry.studentId,
              slotId,
              date: new Date(date),
            },
          },
        });

        // ✅ CRITICAL FIX: Safely check both record and notifyJob?.id to prevent crashes
        if (record && notifyJob?.id) {
          await prisma.studentLessonAttendance.update({
            where: { id: record.id },
            data: { notificationHeld: true, notificationJobId: notifyJob.id },
          });
        }
      }
    }

    console.log(`[AttendanceWorker] Register saved: ${results.length - 1} records`);
    return { ok: true, count: results.length - 1 };
  }

  throw new Error(`Unknown attendance job type: ${type}`);
}

// 3. The actual worker simply delegates to this extracted function
// ✅ FIX-2: Queue name MUST be 'attendance-queue' to match the API producer
export const attendanceWorker = new Worker('attendance-queue', processAttendanceJob, {
  connection,
  concurrency: 5,
});

attendanceWorker.on('completed', (job) => {
  console.log(`[AttendanceWorker] Job ${job.id} completed`);
});

attendanceWorker.on('failed', (job, err) => {
  console.error(`[AttendanceWorker] Job ${job?.id} failed:`, err.message);
});