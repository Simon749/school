'use client';

import { useState, useEffect, useRef } from 'react';

type ExportType = 'attendance-class' | 'attendance-student' | 'attendance-teacher';

type Stream = {
  id: string;
  name: string;
  grade?: { name?: string | null } | null;
};

export default function AttendanceExportsPage() {
  const [streams, setStreams] = useState<Stream[]>([]);
  const [loadingStreams, setLoadingStreams] = useState(true);
  const [streamId, setStreamId] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [activeExportType, setActiveExportType] = useState<ExportType | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = () => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  useEffect(() => {
    let active = true;
    setLoadingStreams(true);

    fetch('/api/streams')
      .then(async (res) => {
        if (!res.ok) throw new Error('Failed to load streams');
        return res.json();
      })
      .then((data) => {
        if (!active) return;
        const list = Array.isArray(data) ? data : data.streams || [];
        setStreams(list);
      })
      .catch((err) => {
        console.error('Failed to load streams:', err);
      })
      .finally(() => {
        if (active) setLoadingStreams(false);
      });

    return () => {
      active = false;
      stopPolling();
    };
  }, []);

  const pollJobStatus = (id: string) => {
    stopPolling();

    pollRef.current = setInterval(async () => {
      try {
        const res = await fetch(`/api/export/status/${id}`);
        const data = await res.json();

        setStatus(data.status);

        if (data.status === 'completed') {
          stopPolling();
          setDownloadUrl(data.downloadUrl || null);
          setActiveExportType(null);
        } else if (data.status === 'failed') {
          stopPolling();
          alert(`Export failed: ${data.error || 'Unknown error'}`);
          setActiveExportType(null);
        }
      } catch {
        stopPolling();
        setStatus('failed');
        setActiveExportType(null);
      }
    }, 2000);
  };

  const handleExport = async (type: ExportType) => {
    if (!startDate || !endDate) {
      alert('Please select a start and end date');
      return;
    }

    if (type === 'attendance-class' && !streamId) {
      alert('Please select a stream for the class register export');
      return;
    }

    stopPolling();
    setDownloadUrl(null);
    setJobId(null);
    setActiveExportType(type);
    setStatus('Queuing export...');

    try {
      const res = await fetch('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type,
          filters: {
            streamId: streamId || undefined,
            startDate,
            endDate,
          },
          format: 'csv',
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to queue export');

      setJobId(data.jobId);
      setStatus(data.status || 'queued');
      pollJobStatus(data.jobId);
    } catch (error) {
      alert((error as Error).message);
      setStatus(null);
      setActiveExportType(null);
    }
  };

  const isExporting = activeExportType !== null;

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-gray-900">Attendance Exports</h1>
        <p className="text-sm text-gray-500 mt-1">
          Export class registers, student summaries, and teacher attendance logs as CSV.
        </p>
      </div>

      <div className="bg-white border rounded-lg p-6 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              Stream (Required for Class Register)
            </label>
            <select
              value={streamId}
              onChange={(e) => setStreamId(e.target.value)}
              disabled={loadingStreams || isExporting}
              className="w-full px-3 py-2 border rounded-md text-sm bg-white"
            >
              <option value="">
                {loadingStreams ? 'Loading streams...' : 'All streams / Select stream...'}
              </option>
              {streams.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.grade?.name ? `${s.grade.name} ${s.name}` : s.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Start Date</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              disabled={isExporting}
              className="w-full px-3 py-2 border rounded-md text-sm"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">End Date</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              disabled={isExporting}
              className="w-full px-3 py-2 border rounded-md text-sm"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-3 pt-2">
          <button
            type="button"
            onClick={() => handleExport('attendance-class')}
            disabled={isExporting}
            className={`px-4 py-2 text-sm font-medium text-white rounded-md ${
              isExporting ? 'bg-gray-400 cursor-not-allowed' : 'bg-blue-600 hover:bg-blue-700'
            }`}
          >
            {activeExportType === 'attendance-class' ? 'Exporting Class...' : 'Export Class Register'}
          </button>

          <button
            type="button"
            onClick={() => handleExport('attendance-student')}
            disabled={isExporting}
            className={`px-4 py-2 text-sm font-medium border rounded-md ${
              isExporting
                ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                : 'bg-white text-gray-800 hover:bg-gray-50'
            }`}
          >
            {activeExportType === 'attendance-student'
              ? 'Exporting Summary...'
              : 'Export Student Summary'}
          </button>

          <button
            type="button"
            onClick={() => handleExport('attendance-teacher')}
            disabled={isExporting}
            className={`px-4 py-2 text-sm font-medium border rounded-md ${
              isExporting
                ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                : 'bg-white text-gray-800 hover:bg-gray-50'
            }`}
          >
            {activeExportType === 'attendance-teacher'
              ? 'Exporting Log...'
              : 'Export Teacher Log'}
          </button>
        </div>

        {status && (
          <div className="mt-4 p-3 bg-gray-50 rounded-md text-sm space-y-1">
            <p className="font-medium">Status: {status}</p>
            {jobId && <p className="text-xs text-gray-500">Job ID: {jobId}</p>}
            {downloadUrl && (
              <a
                href={downloadUrl}
                download
                className="mt-2 inline-block text-blue-600 hover:underline font-medium"
              >
                Download CSV
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  );
}