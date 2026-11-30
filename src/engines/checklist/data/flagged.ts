import type { GoalApplies } from '../types';

/**
 * The flag captures (local.txt, proof.txt, proof on the DC): labs and exam sims score in flags, a client engagement
 * has none (RAV-102, RAV-172).
 */
export const FLAGGED: GoalApplies = { kinds: ['lab', 'exam-sim'] };
