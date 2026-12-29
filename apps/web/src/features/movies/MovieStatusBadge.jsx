import { CirclePlay, Clock, EyeOff, HelpCircle } from 'lucide-react';
import { Badge } from '../../components/ui/feedback.jsx';
import { MOVIE_STATUS_LABELS } from './movies.api.js';
import './movie-status.css';

const icons = { now_showing: CirclePlay, coming_soon: Clock, hidden: EyeOff };

export function MovieStatusBadge({ status }) {
  const known = Object.hasOwn(icons, status);
  const Icon = known ? icons[status] : HelpCircle;
  return (
    <Badge className="movie-status" data-status={known ? status : 'unknown'}>
      <Icon aria-hidden="true" size={14} />
      {known ? MOVIE_STATUS_LABELS[status] : status || 'Chưa xác định'}
    </Badge>
  );
}
