// Reading the basic details from Aadhaar OCR text (decision 0012). DUMMY text only, never real data.
import { describe, expect, it } from 'vitest';
import { mergeDetails, parseAadhaarText, stripIdNumbers } from '../src/modules/walk-ins/aadhaar-details';

const LETTER = `Government of India
Enrolment No.: 0000/00000/00000
To
@#% ~~ &&
DUMMY Lakshmi Devi
12/4 A,
Gandhi Street,
Near Bus Stand
VTC: Peelamedu
PO: Peelamedu
District: Coimbatore
State: Tamil Nadu
PIN Code: 641004
Mobile: 9000000000
Your Aadhaar No. :
2345 6789 0124
VID : 9123 4567 8901 2345
DUMMY Lakshmi Devi
DOB: 15/06/1989
FEMALE`;

const FRONT = `Government of India
DUMMY Ravi Kumar
DOB: 01/01/1990
MALE
2345 6789 0124`;

const BACK = `Unique Identification Authority of India
Address:
S/O: DUMMY Murugan, 7/22, Kamaraj Road, Ram Nagar,
Coimbatore North, PO: Ram Nagar, DIST:
Coimbatore, Tamil Nadu - 641009
2345 6789 0124`;

describe('reading Aadhaar details from OCR text', () => {
  it('reads an e-Aadhaar letter: name, birth date, gender, labelled address', () => {
    const d = parseAadhaarText(LETTER);
    expect(d.full_name).toBe('DUMMY Lakshmi Devi');
    expect(d.date_of_birth).toBe('1989-06-15');
    expect(d.gender).toBe('female');
    expect(d.address).toMatchObject({ door_number: '12/4 A', street: 'Gandhi Street', village: 'Peelamedu', city: 'Peelamedu', district: 'Coimbatore', state: 'Tamil Nadu', pin_code: '641004' });
  });

  it('reads a card front and a card back, and joins them', () => {
    const front = parseAadhaarText(FRONT);
    expect(front).toEqual({ full_name: 'DUMMY Ravi Kumar', date_of_birth: '1990-01-01', gender: 'male' });
    const back = parseAadhaarText(BACK);
    expect(back.address).toMatchObject({ door_number: '7/22', street: 'Kamaraj Road', district: 'Coimbatore', state: 'Tamil Nadu', pin_code: '641009', city: 'Coimbatore' });
    expect(back.address!.area).toContain('Ram Nagar');
    // S/O names the father (decision 0022); the name never ends up in the address.
    expect(back.father_name).toBe('DUMMY Murugan');
    expect(JSON.stringify(back.address)).not.toContain('Murugan');
    const both = mergeDetails(front, back);
    expect(both.full_name).toBe('DUMMY Ravi Kumar');
    expect(both.address?.pin_code).toBe('641009');
  });

  it('never returns a full Aadhaar number or VID, and leaves unreadable fields out', () => {
    for (const t of [LETTER, FRONT, BACK]) {
      const json = JSON.stringify(parseAadhaarText(t));
      expect(json).not.toMatch(/2345|6789|9123|4567 8901/);
    }
    expect(stripIdNumbers('a 234567890124 b 2345 6789 0124 c')).not.toMatch(/\d{4}/);
    expect(parseAadhaarText('blurred @@ ## nothing readable')).toEqual({});
    expect(parseAadhaarText('DUMMY Ravi\nDOB: 31/02/1990').date_of_birth).toBeUndefined(); // not a real date
  });
});
