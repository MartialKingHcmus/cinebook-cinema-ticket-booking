import { useRef, useState } from 'react';
import { Play, X, ExternalLink } from 'lucide-react';
import { Button } from '../../components/ui/button.jsx';

export function getYouTubeVideoId(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return null;
    let id = null;
    if (url.hostname === 'youtu.be') id = url.pathname.slice(1);
    else if (
      ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname) &&
      url.pathname === '/watch'
    )
      id = url.searchParams.get('v');
    else if (
      [
        'youtube.com',
        'www.youtube.com',
        'www.youtube-nocookie.com',
        'youtube-nocookie.com',
      ].includes(url.hostname)
    )
      id = /^\/(?:embed|shorts)\/([^/]+)$/.exec(url.pathname)?.[1];
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function MovieTrailer({ title, trailerUrl, preview = false }) {
  const dialog = useRef(null);
  const [open, setOpen] = useState(false);
  const videoId = getYouTubeVideoId(trailerUrl);
  const label = preview ? 'Xem thử trailer' : 'Xem trailer';
  if (!videoId)
    return (
      <Button asChild variant="outline" className="min-h-11 gap-2">
        <a href={trailerUrl} target="_blank" rel="noopener noreferrer">
          {label} <ExternalLink aria-hidden="true" size={16} />
        </a>
      </Button>
    );
  const close = () => {
    dialog.current?.close();
    setOpen(false);
  };
  return (
    <>
      <Button
        type="button"
        id="movie-trailer-open"
        variant="outline"
        className="min-h-11 gap-2"
        aria-haspopup="dialog"
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
      >
        <Play aria-hidden="true" size={19} /> {label}
      </Button>
      <dialog
        ref={dialog}
        className="cine-trailer-dialog"
        aria-label={`Trailer ${title}`}
        onClose={() => setOpen(false)}
        onCancel={(event) => {
          event.stopPropagation();
          setOpen(false);
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
      >
        <div className="cine-trailer-toolbar">
          <a href={trailerUrl} target="_blank" rel="noopener noreferrer">
            Mở trên YouTube <ExternalLink aria-hidden="true" size={14} />
          </a>
          <Button type="button" variant="outline" id="movie-trailer-close" onClick={close}>
            <X aria-hidden="true" size={17} /> Đóng
          </Button>
        </div>
        <div className="cine-trailer-player">
          {open && (
            <iframe
              title={`Trình phát trailer ${title}`}
              src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&playsinline=1`}
              referrerPolicy="strict-origin-when-cross-origin"
              allow="autoplay; encrypted-media; picture-in-picture"
              allowFullScreen
            />
          )}
        </div>
      </dialog>
    </>
  );
}
