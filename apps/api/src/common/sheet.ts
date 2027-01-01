import ExcelJS from 'exceljs';

export interface SheetColumn { key: string; label: string; type?: 'money' | 'int' | 'date' | 'datetime' }

/** §22.4: a text cell that starts with = + - or @ is escaped so a spreadsheet never runs it. */
export const safeCell = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

const inIndia = (v: unknown) => new Date(new Date(v as string).getTime() + 330 * 60_000);

/** One plain Excel sheet: numbers as numbers, dates as dates. */
export async function sheet(title: string, columns: SheetColumn[], rows: Record<string, unknown>[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'NEWWIN Microfinance';
  const s = wb.addWorksheet(title);
  const format = { money: '#,##0.00', int: '0', date: 'dd-mm-yyyy', datetime: 'dd-mm-yyyy hh:mm' } as const;
  s.columns = columns.map((c) => ({ header: c.label, key: c.key, width: c.type ? 16 : 22, style: c.type ? { numFmt: format[c.type] } : {} }));
  s.getRow(1).font = { bold: true };
  s.views = [{ state: 'frozen', ySplit: 1 }];
  for (const r of rows) {
    s.addRow(
      Object.fromEntries(
        columns.map((c) => {
          const v = r[c.key];
          if (v === null || v === undefined || v === '') return [c.key, null];
          if (c.type === 'money' || c.type === 'int') return [c.key, Number(v)];
          if (c.type === 'date') return [c.key, new Date(`${String(v).slice(0, 10)}T00:00:00Z`)];
          if (c.type === 'datetime') return [c.key, inIndia(v)];
          return [c.key, safeCell(String(v).replace(/_/g, ' '))];
        }),
      ),
    );
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
