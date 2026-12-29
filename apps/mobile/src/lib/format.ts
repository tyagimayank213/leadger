/** Indian grouping done on the text itself, so large amounts never pass through floating point. */
export function rupees(value: string, opts: { sign?: boolean } = {}) {
  const negative = value.startsWith('-');
  const [whole = '0', paise = '00'] = value.replace('-', '').split('.');
  const last = whole.slice(-3);
  const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+$)/g, ',');
  const zero = /^0*$/.test(whole + paise);
  return `${negative && !zero ? '−' : opts.sign && !zero ? '+' : ''}₹${rest ? `${rest},` : ''}${last}${/^0*$/.test(paise) ? '' : `.${paise.padEnd(2, '0').slice(0, 2)}`}`;
}
export const isZero = (v: string) => Number(v) === 0;
/** For bar lengths only. Never used to calculate money. */
export const share = (part: string, whole: string) => (Number(whole) > 0 ? Math.min(1, Math.max(0, Number(part) / Number(whole))) : 0);

const pad = (n: number) => String(n).padStart(2, '0');
export const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const thisMonth = () => today().slice(0, 7);
export function shiftDay(day: string, by: number) {
  const [y, m, d] = day.split('-').map(Number);
  return today(new Date(y!, m! - 1, d! + by));
}
export function shiftMonth(month: string, by: number) {
  const [y, m] = month.split('-').map(Number);
  return today(new Date(y!, m! - 1 + by, 1)).slice(0, 7);
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthName = (month: string, short = false) => { const [y, m] = month.split('-').map(Number); const n = MONTHS[m! - 1]!; return short ? n.slice(0, 3) : `${n} ${y}`; };
export const dayName = (day: string) => { const [y, m, d] = day.split('-').map(Number); return `${d} ${MONTHS[m! - 1]!.slice(0, 3)} ${y}`; };
