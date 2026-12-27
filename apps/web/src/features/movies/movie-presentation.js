import referenceCatalogue from '../../routes/reference-catalogue.json';
const unpublished = new Set(referenceCatalogue.filter(movie => movie.durationMinutes === null).map(movie => movie.id));
export function displayMovieDuration(movie) {
  if (!movie.durationMinutes || (import.meta.env.VITE_MEDICINE_DEMO_CATALOGUE === 'true' && movie.durationMinutes === 1 && unpublished.has(movie.id))) return 'Chưa công bố';
  return movie.durationMinutes >= 60 ? Math.floor(movie.durationMinutes/60)+' giờ '+(movie.durationMinutes%60)+' phút' : movie.durationMinutes+' phút';
}
