export function dateKey(date) {
  return date.toISOString().slice(0, 10);
}

export function validMovieDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && dateKey(date) === value;
}

export function toInputDate(value) {
  if (!validMovieDate(value)) return value ?? '';
  const [year, month, day] = value.split('-');
  return [day, month, year].join('/');
}

export function parseInputDate(value) {
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  if (!parts) return value;
  const canonical = [parts[3], parts[2].padStart(2, '0'), parts[1].padStart(2, '0')].join('-');
  return validMovieDate(canonical) ? canonical : value;
}
