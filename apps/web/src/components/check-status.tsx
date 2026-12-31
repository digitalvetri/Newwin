import { StatusBadge } from './ui';

/** One place for how a check looks (R-01, R-04). The server decides the word in `shown`. */
const TONE: Record<string, 'grey' | 'blue' | 'green' | 'amber' | 'red'> = {
  verified: 'green', accepted: 'green', checked_by_hand: 'blue', not_checked: 'red', manual_review: 'amber', failed: 'red', rejected: 'red', processing: 'blue', pending: 'blue', expired: 'grey', not_submitted: 'grey',
};
const LABEL: Record<string, string> = { checked_by_hand: 'Checked by hand', not_checked: 'Not checked (MOCK)', manual_review: 'Waiting for the Admin', not_submitted: 'Not started' };

/** A field agent gets only the status, not how it was settled (§27.17): "Accepted" covers both ways. */
export const agentShown = (status: string) => (status === 'verified' ? 'accepted' : status);

export const CheckStatus = ({ shown, name }: { shown: string; name?: string }) => <StatusBadge status={`${name ? `${name}: ` : ''}${LABEL[shown] ?? shown}`} tone={TONE[shown]} />;
