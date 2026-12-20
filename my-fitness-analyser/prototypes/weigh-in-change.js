const weight = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 });
const day = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' });

export function previousWeighIn(readings, reading) {
  return readings.find(row => row.dateKey <= reading.dateKey &&
    !(row.source === 'manual' && row.entryKey === reading.id));
}

export function weighInChange(kg, previous) {
  if (!previous) return '';
  const hundredths = Math.round((kg - previous.kg) * 100);
  const date = day.format(new Date(previous.dateKey + 'T12:00:00Z'));
  if (!hundredths) return 'Same as your ' + date + ' weigh-in.';
  const direction = hundredths > 0 ? 'Up' : 'Down';
  return direction + ' ' + weight.format(Math.abs(hundredths) / 100) + ' kg since ' + date + '.';
}
