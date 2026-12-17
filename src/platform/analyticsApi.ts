import { ApiError, httpJson } from '../http';

export { ApiError };

export interface StudentDashboardSummary {
  completedLessons: number;
  totalEnrolledCourses: number;
  reviewedCount: number;
  pendingCount: number;
  needsRevisionCount: number;
  todoCount: number;
  avgScorePct: number | null;
  streakDays: number;
  activeDays14: number;
  dueTopicsCount: number;
  avgMasteryPct: number | null;
  trackedTopicsCount: number;
}

export interface StudentActivityPoint {
  date: string;
  label: string;
  submissions: number;
  lessons: number;
  total: number;
}

export interface StudentScorePoint {
  submissionId: string;
  title: string;
  submittedAt: string;
  score: number;
  maxScore: number;
  pct: number;
}

export interface StudentWeakTopic {
  topic: string;
  masteryPct: number;
  dueForReview: boolean;
  attempts: number;
}

export interface StudentRecentLesson {
  id: string;
  title: string;
  topic: string;
  status: string;
  updatedAt: string | null;
}

export interface StudentDashboardData {
  summary: StudentDashboardSummary;
  activitySeries: StudentActivityPoint[];
  scoreHistory: StudentScorePoint[];
  weakTopics: StudentWeakTopic[];
  recentLessons: StudentRecentLesson[];
}

export interface TeacherAnalyticsKpis {
  totalStudents: number;
  activeStudentsInPeriod: number;
  totalTeachers: number;
  submissionsInPeriod: number;
  submissionsTotal: number;
  pendingReviewCount: number;
  needsRevisionCount: number;
  avgScorePct: number | null;
  lessonsCompletedInPeriod: number;
  chatMessagesInPeriod: number;
  unreadMessages: number;
  totalNotes: number;
  totalBankItems: number;
  verifiedBankItems: number;
  activeCourses: number;
  totalEnrollments: number;
}

export interface TeacherDailyActivityPoint {
  date: string;
  label: string;
  submissions: number;
  reviewed: number;
  lessons: number;
  messages: number;
  newUsers: number;
}

export interface TeacherScoreBucket {
  label: string;
  count: number;
  tone: 'success' | 'accent' | 'warn' | 'danger';
}

export interface TeacherTopicStat {
  topic: string;
  avgMasteryPct: number;
  attempts: number;
  studentCount: number;
}

export interface TeacherAttentionStudent {
  id: string;
  fullName: string;
  grade: string;
  pendingCount: number;
  revisionCount: number;
  avgMasteryPct: number | null;
  lastActivityAt: string | null;
}

export interface GradeCoveragePoint {
  grade: number;
  label: string;
  notesCount: number;
  bankCount: number;
  verifiedBankCount: number;
}

export interface TeacherAnalyticsData {
  scope: 'platform' | 'teacher';
  days: 7 | 30 | 90;
  kpis: TeacherAnalyticsKpis;
  dailyActivity: TeacherDailyActivityPoint[];
  scoreDistribution: TeacherScoreBucket[];
  submissionBreakdown: {
    reviewed: number;
    pending: number;
    needsRevision: number;
    autoGraded: number;
    manualGraded: number;
  };
  topTopics: TeacherTopicStat[];
  studentsNeedingAttention: TeacherAttentionStudent[];
  contentByGrade: GradeCoveragePoint[];
}

const ANALYTICS_DEFAULT_ERROR = 'Не получилось загрузить аналитику. Попробуйте ещё раз.';

export function fetchMyDashboard(signal?: AbortSignal): Promise<StudentDashboardData> {
  return httpJson<StudentDashboardData>('/api/me/dashboard', {
    signal,
    defaultError: ANALYTICS_DEFAULT_ERROR,
  });
}

export function fetchTeacherAnalytics(
  days: 7 | 30 | 90 = 30,
  signal?: AbortSignal,
): Promise<TeacherAnalyticsData> {
  return httpJson<TeacherAnalyticsData>(`/api/teacher/analytics?days=${days}`, {
    signal,
    defaultError: ANALYTICS_DEFAULT_ERROR,
  });
}
