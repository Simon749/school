'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { flushOfflineAttendance, queueOfflineAttendance } from '@/lib/offline/attendance-queue';

type RegisterEntry = {
  studentId: string;
  firstName: string;
  lastName: string;
  status: 'present' | 'absent' | 'late' | 'excused' | null;
  absenceReason: string | null;
  marked: boolean;
};

// ✅ FIX-1: Helper to get YYYY-MM-DD in Africa/Nairobi to prevent UTC skew
const getTodayNairobi = () => {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
};

export default function AttendanceRegisterPage() {
  const { slotId } = useParams();
  const router = useRouter();
  const [register, setRegister] = useState<RegisterEntry[]>([]);
  const [slot, setSlot] = useState<any>(null);
  const [date, setDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  // ✅ GAP-4: Generate a unique idempotency key per register session
  const [operationId] = useState(() => crypto.randomUUID());

  useEffect(() => {
    // ✅ FIX-1: Use Nairobi time instead of UTC
    const today = getTodayNairobi();
    setDate(today);
    fetch(`/api/attendance/student?slotId=${slotId}&date=${today}`)
      .then((r) => r.json())
      .then((d) => {
        setSlot(d.slot);
        setRegister(Array.isArray(d.register) ? d.register : []);
        setIsLocked(d.isLocked ?? false);
        setLoading(false);
      });
  }, [slotId]);

  // ✅ GAP-1 (Prep): Trigger offline sync on page load and network reconnect
  useEffect(() => {
    const handleOnline = () => {
      flushOfflineAttendance().then(({ synced, conflicts }) => {
        if (synced > 0) alert(`Successfully synced ${synced} offline register(s).`);
        if (conflicts > 0) alert(`${conflicts} register(s) conflicted. Please review.`);
      });
    };
    
    window.addEventListener('online', handleOnline);
    if (navigator.onLine) {
      handleOnline(); // Attempt to flush any pending items on load
    }
    
    return () => window.removeEventListener('online', handleOnline);
  }, []);

  function setStatus(studentId: string, status: RegisterEntry['status']) {
    setRegister((prev) => prev.map((e) => (e.studentId === studentId ? { ...e, status } : e)));
  }

  function setReason(studentId: string, reason: string) {
    setRegister((prev) =>
      prev.map((e) => (e.studentId === studentId ? { ...e, absenceReason: reason } : e))
    );
  }

  async function handleSubmit(confirmed = false) {
    if (isLocked) {
      alert('This register is locked. Contact admin to unlock.');
      return;
    }
    setSubmitting(true);
    
    const entries = register
      .filter((e) => e.status !== null)
      .map((e) => ({
        studentId: e.studentId,
        status: e.status!,
        ...(e.absenceReason !== null ? { absenceReason: e.absenceReason } : {}),
      }));

    // ⚠️ TODO: Replace 'CURRENT_USER_ID' with actual user ID from your auth provider 
    // (e.g., `const { user } = useUser();` if using Clerk, then pass `user.id`)
    const currentUserId = 'CURRENT_USER_ID'; 

    try {
      const res = await fetch('/api/attendance/student', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          // ✅ GAP-4: Send idempotency key to prevent duplicate notifications on retry
          'Idempotency-Key': operationId 
        },
        body: JSON.stringify({ slotId, date, entries, confirmed }),
      });
      
      const json = await res.json();

      if (json.requiresConfirmation) {
        setShowConfirm(true);
        setSubmitting(false);
        return;
      }

      if (!res.ok) {
        // ✅ GAP-1: Fallback to offline queue if network fails or server is down (5xx)
        if (!navigator.onLine || res.status >= 500) {
          await queueOfflineAttendance({
            schoolId: slot.schoolId,
            slotId: slotId as string,
            date,
            entries,
            markedBy: currentUserId,
          });
          alert('Saved offline. Will sync automatically when connection is restored.');
          router.push('/teacher');
          return;
        }
        alert(json.error || 'Failed to save');
        setSubmitting(false);
        return;
      }

      router.push('/teacher');
    } catch (error) {
      // ✅ GAP-1: Catch network errors (e.g., fetch throws on total offline)
      await queueOfflineAttendance({
        schoolId: slot.schoolId,
        slotId: slotId as string,
        date,
        entries,
        markedBy: currentUserId,
      });
      alert('Saved offline. Will sync automatically when connection is restored.');
      router.push('/teacher');
    }
  }

  if (loading) return <div className="p-6">Loading register...</div>;

  const safeRegister = register ?? [];
  const presentCount = safeRegister.filter((e) => e.status === 'present').length;
  const absentCount = safeRegister.filter((e) => e.status === 'absent').length;

  return (
    <div className="p-4 max-w-3xl mx-auto space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">
            {slot?.learningArea?.name} — {slot?.stream?.grade?.name} {slot?.stream?.name}
          </h1>
          <p className="text-sm text-gray-500">
            {slot?.period?.name} ({date})
          </p>
        </div>
        <div className="flex gap-2">
          <Badge variant="secondary">Present: {presentCount}</Badge>
          <Badge variant="destructive">Absent: {absentCount}</Badge>
        </div>
      </div>

      <Button
        size="sm"
        variant="outline"
        onClick={() => setRegister((p) => p.map((e) => ({ ...e, status: 'present' })))}
      >
        Mark All Present
      </Button>

      <div className="space-y-2">
        {safeRegister.map((entry) => (
          <Card key={entry.studentId} className={entry.status === 'absent' ? 'border-red-200' : ''}>
            <CardContent className="p-3 flex items-center justify-between gap-3">
              <div className="flex-1">
                <p className="font-medium">
                  {entry.firstName} {entry.lastName}
                </p>
              </div>
              <div className="flex gap-1">
                {(['present', 'absent', 'late', 'excused'] as const).map((s) => (
                  <Button
                    key={s}
                    size="sm"
                    variant={entry.status === s ? 'default' : 'outline'}
                    className={
                      entry.status === s
                        ? s === 'absent'
                          ? 'bg-red-600'
                          : s === 'present'
                            ? 'bg-green-600'
                            : ''
                        : ''
                    }
                    onClick={() => setStatus(entry.studentId, s)}
                  >
                    {s?.[0]?.toUpperCase() ?? ''}
                    {s?.slice(1) ?? ''}
                  </Button>
                ))}
              </div>
              {entry.status === 'absent' && (
                <select
                  className="text-sm border rounded px-2 py-1"
                  value={entry.absenceReason || ''}
                  onChange={(e) => setReason(entry.studentId, e.target.value)}
                >
                  <option value="">Reason...</option>
                  <option value="sick">Sick</option>
                  <option value="parent_pickup">Parent Pickup</option>
                  <option value="activity">School Activity</option>
                  <option value="unknown">Unknown</option>
                </select>
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      {showConfirm && (
        <Card className="border-amber-300 bg-amber-50">
          <CardHeader>
            <CardTitle className="text-sm">High Absence Rate</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <p className="text-sm">
              You are marking most students absent. Is today a school event?
            </p>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => handleSubmit(true)}>
                Yes, Confirm
              </Button>
              <Button size="sm" variant="outline" onClick={() => setShowConfirm(false)}>
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Button className="w-full" disabled={submitting} onClick={() => handleSubmit()}>
        {submitting ? 'Saving...' : 'Submit Register'}
      </Button>
    </div>
  );
}