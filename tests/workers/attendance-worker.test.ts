import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notificationQueue } from '@/lib/queue'; // Import to assert on the mock

// 1. Define ALL mock functions needed by the unified worker
const slotFindUnique = vi.fn();
const slotFindFirst = vi.fn();
const schoolFindUnique = vi.fn();
const teacherFindFirst = vi.fn();
const calendarFindUnique = vi.fn();
const teacherAttUpsert = vi.fn();
const teacherAttFindUnique = vi.fn();
const studentAttUpsert = vi.fn();
const studentAttFindUnique = vi.fn();
const studentAttUpdate = vi.fn();
const lessonRegisterUpsert = vi.fn();
const userFindFirst = vi.fn();

vi.mock('@/lib/db', () => {
  const mockPrisma: any = {};
  
  Object.defineProperty(mockPrisma, 'school', {
    get: () => ({ findUnique: (...a: unknown[]) => schoolFindUnique(...a) }),
  });
  Object.defineProperty(mockPrisma, 'teacher', {
    get: () => ({ findFirst: (...a: unknown[]) => teacherFindFirst(...a) }),
  });
  Object.defineProperty(mockPrisma, 'timetableSlot', {
    get: () => ({ 
      findUnique: (...a: unknown[]) => slotFindUnique(...a),
      findFirst: (...a: unknown[]) => slotFindFirst(...a),
    }),
  });
  Object.defineProperty(mockPrisma, 'schoolCalendarDay', {
    get: () => ({ findUnique: (...a: unknown[]) => calendarFindUnique(...a) }),
  });
  Object.defineProperty(mockPrisma, 'teacherAttendance', {
    get: () => ({
      upsert: (...a: unknown[]) => teacherAttUpsert(...a),
      findUnique: (...a: unknown[]) => teacherAttFindUnique(...a),
    }),
  });
  Object.defineProperty(mockPrisma, 'studentLessonAttendance', {
    get: () => ({ 
      upsert: (...a: unknown[]) => studentAttUpsert(...a),
      findUnique: (...a: unknown[]) => studentAttFindUnique(...a),
      update: (...a: unknown[]) => studentAttUpdate(...a),
    }),
  });
  Object.defineProperty(mockPrisma, 'lessonRegister', {
    get: () => ({ upsert: (...a: unknown[]) => lessonRegisterUpsert(...a) }),
  });
  Object.defineProperty(mockPrisma, 'user', {
    get: () => ({ findFirst: (...a: unknown[]) => userFindFirst(...a) }),
  });

  mockPrisma.$transaction = async (arg: any) => {
    if (Array.isArray(arg)) {
      return Promise.all(arg);
    }
    if (typeof arg === 'function') {
      return arg(mockPrisma);
    }
    return arg;
  };

  return { prisma: mockPrisma };
});

// ✅ CRITICAL FIX: Mock inline to completely avoid Vitest hoisting/closure issues
vi.mock('@/lib/queue', () => ({
  notificationQueue: {
    add: vi.fn().mockResolvedValue({ id: 'notif-job-123' }),
  },
}));

vi.mock('@/lib/calendar', () => ({
  getCalendarDay: (...a: unknown[]) => calendarFindUnique(...a),
}));

import { processAttendanceJob } from '../../workers/attendance.worker';

const SLOT = '55555555-5555-4555-8555-555555555555';
const TODAY = '2026-10-26';

beforeEach(() => {
  // 2. Reset ALL mocks before every test
  for (const m of [
    slotFindUnique, slotFindFirst, schoolFindUnique, teacherFindFirst,
    calendarFindUnique, teacherAttUpsert, teacherAttFindUnique,
    studentAttUpsert, studentAttFindUnique, studentAttUpdate,
    lessonRegisterUpsert, userFindFirst,
  ]) {
    m.mockReset();
  }
  
  // Clear the inline notificationQueue mock
  vi.mocked(notificationQueue.add).mockClear();
  
  // 3. Provide default successful return values for ALL validation steps
  schoolFindUnique.mockResolvedValue({ id: 'school-A', deletedAt: null });
  teacherFindFirst.mockResolvedValue({ id: 't-1', schoolId: 'school-A' });
  
  const defaultSlot = {
    schoolId: 'school-A',
    isPublished: true,
    learningArea: { name: 'Math' },
    secondPeriodId: null,
  };
  slotFindUnique.mockResolvedValue(defaultSlot);
  slotFindFirst.mockResolvedValue(defaultSlot);
  
  calendarFindUnique.mockResolvedValue({ dayType: 'school_day', timetableType: 'normal' });
  teacherAttUpsert.mockResolvedValue({ id: 'att-1' });
  studentAttUpsert.mockResolvedValue({ id: 's-att-1' });
  
  // ✅ CRITICAL FIX: Ensure these return objects with an 'id' property
  studentAttFindUnique.mockResolvedValue({ id: 's-att-1' });
  studentAttUpdate.mockResolvedValue({ id: 's-att-1' });
  
  lessonRegisterUpsert.mockResolvedValue({ id: 'reg-1' });
  teacherAttFindUnique.mockResolvedValue(null);
  userFindFirst.mockResolvedValue({ id: 'parent-1' });
});

describe('Attendance Worker Processor (R2-05 / R4-11)', () => {
  describe('teacher-check-in job', () => {
    it('processes successfully when slot and calendar are valid', async () => {
      const job = {
        data: {
          type: 'teacher-check-in',
          payload: {
            teacherId: 't-1',
            schoolId: 'school-A',
            slotId: SLOT,
            date: TODAY,
            checkedInAt: new Date().toISOString(),
            checkInLat: 0,
            checkInLng: 0,
            geofencePassed: true,
            qrScanned: true,
            status: 'present',
            minutesLate: 0,
            lessonNotes: 'test',
          },
        },
      };

      const result = await processAttendanceJob(job);
      expect(result).toHaveProperty('id', 'att-1');
      expect(teacherAttUpsert).toHaveBeenCalled();
    });

    it('throws (triggers retry) if calendar day is not a school_day (R2-05)', async () => {
      calendarFindUnique.mockResolvedValue({ dayType: 'holiday', timetableType: 'none' });
      const job = {
        data: {
          type: 'teacher-check-in',
          payload: {
            teacherId: 't-1',
            schoolId: 'school-A',
            slotId: SLOT,
            date: TODAY,
            checkedInAt: new Date().toISOString(),
            checkInLat: 0,
            checkInLng: 0,
            geofencePassed: true,
            qrScanned: true,
            status: 'present',
            minutesLate: 0,
            lessonNotes: 'test',
          },
        },
      };

      await expect(processAttendanceJob(job)).rejects.toThrow(
        'Cannot process check-in: holiday day'
      );
      expect(teacherAttUpsert).not.toHaveBeenCalled();
    });

    it('throws if slot schoolId does not match payload (R2-05)', async () => {
      // Prisma's findFirst with a `where` clause returns `null` if no match
      slotFindFirst.mockResolvedValue(null);
      
      const job = {
        data: {
          type: 'teacher-check-in',
          payload: {
            teacherId: 't-1',
            schoolId: 'school-A',
            slotId: SLOT,
            date: TODAY,
            checkedInAt: new Date().toISOString(),
            checkInLat: 0,
            checkInLng: 0,
            geofencePassed: true,
            qrScanned: true,
            status: 'present',
            minutesLate: 0,
            lessonNotes: 'test',
          },
        },
      };

      await expect(processAttendanceJob(job)).rejects.toThrow(
        `Slot ${SLOT} not found, unpublished, or wrong school`
      );
    });

    it('prevents silent overwrite if teacher already checked in (ATT-12)', async () => {
      teacherAttFindUnique.mockResolvedValue({
        id: 'att-existing',
        checkedInAt: new Date('2026-10-26T08:00:00Z'),
      });

      const job = {
        data: {
          type: 'teacher-check-in',
          payload: {
            teacherId: 't-1',
            schoolId: 'school-A',
            slotId: SLOT,
            date: TODAY,
            checkedInAt: new Date('2026-10-26T09:00:00Z').toISOString(),
            status: 'present',
          },
        },
      } as any;

      await expect(processAttendanceJob(job)).rejects.toThrow('TEACHER_ALREADY_CHECKED_IN');
      expect(teacherAttUpsert).not.toHaveBeenCalled();
    });

    it('auto-covers the second period for a double lesson (ATT-12)', async () => {
      const secondPeriodId = 'second-period-uuid';
      slotFindFirst.mockResolvedValue({
        schoolId: 'school-A',
        isPublished: true,
        learningArea: { name: 'Math' },
        secondPeriodId,
      });

      const job = {
        data: {
          type: 'teacher-check-in',
          payload: {
            teacherId: 't-1',
            schoolId: 'school-A',
            slotId: SLOT,
            date: TODAY,
            checkedInAt: new Date().toISOString(),
            status: 'present',
          },
        },
      } as any;

      await processAttendanceJob(job);

      expect(teacherAttUpsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            teacherId_slotId_date: {
              teacherId: 't-1',
              slotId: secondPeriodId,
              date: new Date(TODAY),
            },
          },
          create: expect.objectContaining({
            status: 'covered',
            lessonNotes: expect.stringContaining('Auto-covered via double lesson'),
          }),
        })
      );
    });

    it('throws if location data is too old (>5 mins) (ATT-05)', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-10-26T08:00:00Z'));
      const sixMinutesAgo = Date.now() - 6 * 60 * 1000;

      const job = {
        data: {
          type: 'teacher-check-in',
          payload: {
            teacherId: 't-1',
            schoolId: 'school-A',
            slotId: SLOT,
            date: TODAY,
            checkedInAt: new Date().toISOString(),
            locationTimestamp: sixMinutesAgo,
            locationAccuracy: 10,
          },
        },
      } as any;

      await expect(processAttendanceJob(job)).rejects.toThrow('LOCATION_TOO_OLD');
      expect(teacherAttUpsert).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it('throws if GPS accuracy is too low (>50m) (ATT-05)', async () => {
      const job = {
        data: {
          type: 'teacher-check-in',
          payload: {
            teacherId: 't-1',
            schoolId: 'school-A',
            slotId: SLOT,
            date: TODAY,
            checkedInAt: new Date().toISOString(),
            locationTimestamp: Date.now(),
            locationAccuracy: 75,
          },
        },
      } as any;

      await expect(processAttendanceJob(job)).rejects.toThrow('LOCATION_ACCURACY_TOO_LOW');
      expect(teacherAttUpsert).not.toHaveBeenCalled();
    });
  });

  describe('student-register job', () => {
    it('processes successfully, locks register, and queues absence alerts for unknown reasons', async () => {
      const job = {
        data: {
          type: 'student-register',
          payload: {
            schoolId: 'school-A',
            slotId: SLOT,
            date: TODAY,
            markedBy: 't-1',
            entries: [
              { studentId: 's1', status: 'present' },
              { studentId: 's2', status: 'absent', absenceReason: 'unknown' },
            ],
          },
        },
      };

      const result = await processAttendanceJob(job);
      expect(result).toEqual({ ok: true, count: 2 });

      expect(lessonRegisterUpsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: { isLocked: true, submittedAt: expect.any(Date), submittedBy: 't-1' },
          create: expect.objectContaining({ isLocked: true, submittedAt: expect.any(Date), submittedBy: 't-1' }),
        })
      );
      
      // Verify the notification queue was called with the correct delay
      expect(notificationQueue.add).toHaveBeenCalledWith(
        'absence-alert',
        expect.objectContaining({ data: expect.objectContaining({ studentId: 's2' }) }),
        expect.objectContaining({ delay: 15 * 60 * 1000 })
      );
    });

    it('throws (triggers retry) if calendar day is not a school_day (R2-05)', async () => {
      calendarFindUnique.mockResolvedValue({ dayType: 'exam_day', timetableType: 'exam' });
      const job = {
        data: {
          type: 'student-register',
          payload: {
            schoolId: 'school-A',
            slotId: SLOT,
            date: TODAY,
            markedBy: 't-1',
            entries: [],
          },
        },
      };

      await expect(processAttendanceJob(job)).rejects.toThrow(
        'Cannot process register: exam_day day'
      );
      expect(studentAttUpsert).not.toHaveBeenCalled();
    });
  });
});