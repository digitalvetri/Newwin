/**
 * Whole numbers in Tamil words, for the amount in words on the Tamil loan form (C-26). Number words
 * only: the wording of the form itself is New Win's and is never made here (rule 7).
 */
const ONES = ['', 'ஒன்று', 'இரண்டு', 'மூன்று', 'நான்கு', 'ஐந்து', 'ஆறு', 'ஏழு', 'எட்டு', 'ஒன்பது', 'பத்து', 'பதினொன்று', 'பன்னிரண்டு', 'பதிமூன்று', 'பதினான்கு', 'பதினைந்து', 'பதினாறு', 'பதினேழு', 'பதினெட்டு', 'பத்தொன்பது'];
const TENS = ['', '', 'இருபது', 'முப்பது', 'நாற்பது', 'ஐம்பது', 'அறுபது', 'எழுபது', 'எண்பது', 'தொண்ணூறு'];
/** The form a ten or a hundred takes before a smaller number. */
const TENS_BEFORE = ['', '', 'இருபத்து', 'முப்பத்து', 'நாற்பத்து', 'ஐம்பத்து', 'அறுபத்து', 'எழுபத்து', 'எண்பத்து', 'தொண்ணூற்று'];
const HUNDREDS = ['', 'நூறு', 'இருநூறு', 'முந்நூறு', 'நானூறு', 'ஐநூறு', 'அறுநூறு', 'எழுநூறு', 'எண்ணூறு', 'தொள்ளாயிரம்'];
const HUNDREDS_BEFORE = ['', 'நூற்று', 'இருநூற்று', 'முந்நூற்று', 'நானூற்று', 'ஐநூற்று', 'அறுநூற்று', 'எழுநூற்று', 'எண்ணூற்று', 'தொள்ளாயிரத்து'];
const SIGN: Record<string, string> = { ஆ: 'ா', இ: 'ி', ஏ: 'ே', எ: 'ெ', ஐ: 'ை', ஒ: 'ொ' };

/** Joins two words where the first ends in the short u and the second starts with a vowel: பத்து + ஆயிரம். */
function join(a: string, b: string): string {
  const sign = SIGN[b[0]!];
  return a.endsWith('ு') && sign ? a.slice(0, -1) + sign + b.slice(1) : `${a} ${b}`;
}

function below1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  if (h) return r ? `${HUNDREDS_BEFORE[h]!} ${below1000(r)}` : HUNDREDS[h]!;
  if (r < 20) return ONES[r]!;
  return r % 10 ? join(TENS_BEFORE[Math.floor(r / 10)]!, ONES[r % 10]!) : TENS[Math.floor(r / 10)]!;
}

function thousands(n: number): string {
  if (n === 1) return 'ஆயிரம்';
  if (n === 3) return 'மூவாயிரம்';
  const w = below1000(n);
  return w.endsWith('ொன்று') ? `${w.slice(0, -5)}ோராயிரம்` : join(w, 'ஆயிரம்');
}

/** 1 to 99,99,999. Anything else gives null: the blank then stays empty for the pen instead of a wrong word. */
export function tamilNumber(n: number): string | null {
  if (!Number.isInteger(n) || n < 1 || n > 9_999_999) return null;
  const lakh = Math.floor(n / 100_000);
  const thousand = Math.floor((n % 100_000) / 1000);
  const rest = n % 1000;
  const parts: string[] = [];
  if (lakh) parts.push(`${lakh === 1 ? 'ஒரு' : below1000(lakh)} ${thousand || rest ? 'லட்சத்து' : 'லட்சம்'}`);
  if (thousand) parts.push(rest ? thousands(thousand).replace(/ம்$/, 'த்து') : thousands(thousand));
  if (rest) parts.push(below1000(rest));
  return parts.join(' ');
}
