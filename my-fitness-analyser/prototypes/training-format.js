export function recordedTime(value){
 if(!Number.isFinite(value))return '—';
 const minutes=Math.round(value/60);
 return minutes<60?minutes+' min':Math.floor(minutes/60)+'h '+minutes%60+'m';
}
