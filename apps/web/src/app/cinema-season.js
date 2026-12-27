export function isCinemaSeason(now=new Date()) {
  const override=new URLSearchParams(window.location.search).get('season');
  if(override==='on'||override==='off')return override==='on';
  return now.getMonth()===11 || (now.getMonth()===0&&now.getDate()<4);
}