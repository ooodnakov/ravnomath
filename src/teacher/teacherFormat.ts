import type { SelfCheck } from '../types';
import type { GrammaticalGender, SubmissionStatus } from './teacherTypes';

export const SUBMISSION_STATUS_LABELS: Record<SubmissionStatus, string> = {
  submitted: 'Ждёт проверки',
  in_review: 'Проверяется',
  needs_revision: 'На доработке',
  reviewed: 'Проверено',
};

const SELF_CHECK_BY_GENDER: Record<GrammaticalGender, Record<SelfCheck, string>> = {
  female: {
    alone: 'Сама',
    hint: 'С подсказкой',
    stuck: 'Не поняла',
  },
  male: {
    alone: 'Сам',
    hint: 'С подсказкой',
    stuck: 'Не понял',
  },
  neutral: {
    alone: 'Самостоятельно',
    hint: 'С подсказкой',
    stuck: 'Не получилось',
  },
};

export function formatStudentSelfCheck(
  selfCheck: SelfCheck,
  gender?: GrammaticalGender,
): string {
  const table =
    gender === 'female' || gender === 'male' || gender === 'neutral'
      ? SELF_CHECK_BY_GENDER[gender]
      : SELF_CHECK_BY_GENDER.neutral;
  return table[selfCheck];
}
