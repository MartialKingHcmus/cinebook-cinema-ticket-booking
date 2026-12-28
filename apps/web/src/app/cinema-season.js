export function isCinemaSeason() {
  return new URLSearchParams(window.location.search).get('season') !== 'off';
}
