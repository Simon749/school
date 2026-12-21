// Centralized export queue configuration
export { exportQueue } from '@/lib/queue';

export type ExportType =
  | 'attendance-class'
  | 'attendance-student'
  | 'attendance-teacher'
  | 'fees-daily'
  | 'fees-term'
  | 'fees-defaulters'
  | 'results-markbook'
  | 'results-portfolio'
  | 'students';

export interface ExportJobData {
  type: ExportType;
  schoolId: string;
  userId: string;
  filters: Record<string, any>;
  format: 'csv' | 'pdf';
}