import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CalendarDays, ChevronLeft, ChevronRight, Film, Pause, Play, Ticket } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { Button } from '../components/ui/button.jsx';
import { ErrorState, LoadingState } from '../components/async-state.jsx';
import { fetchPublicMovies, movieQueryKeys, MovieCard } from '../features/movies/index.js';
import { fetchPublicShowtimes, getVietnamDateKey } from '../features/showtimes/index.js';
import referenceCatalogue from './reference-catalogue.json';
import { ReferenceServices, RankedMovies, SeasonalHero } from './medicine-home-details.jsx';
import { isCinemaSeason } from '../app/cinema-season.js';

const DEMO = import.meta.env.VITE_MEDICINE_DEMO_CATALOGUE === 'true';
const REFERENCE_HERO = ['31c8deca-29ad-5c51-906b-bffb1bc1e481','71d3b380-7370-53e3-9d3a-2d66c01e5904','d380ff95-8bb2-5cf8-bf1f-2a3ab4d8b62e'];
const TILTS = [-2.2,1.4,-.8,2.4,1.7,-1.6,2.1,-1.2];
const time = (value) => new Intl.DateTimeFormat('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',hour:'2-digit',minute:'2-digit'}).format(new Date(value));
const day = (value) => new Intl.DateTimeFormat('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',weekday:'short',day:'2-digit',month:'2-digit'}).format(new Date(value));
const duration = (value) => value ? (value >= 60 ? Math.floor(value/60)+' giờ '+(value%60)+' phút' : value+' phút') : 'Chưa công bố';

function useMovies(status, reference) {
  const options = { status, pageSize: 50, page: 1, sort: 'releaseDate', order: status === 'coming_soon' ? 'asc' : 'desc' };
  return useQuery({queryKey: reference ? ['reference-catalogue',status] : movieQueryKeys.list(options),queryFn:()=>reference ? {data:referenceCatalogue.filter(m=>m.status===status).sort((a,b)=>status==='coming_soon'?a.releaseDate.localeCompare(b.releaseDate):b.releaseDate.localeCompare(a.releaseDate))} : fetchPublicMovies(options),staleTime:30_000});
}

function PosterPicture({movie,className='',eager=false}) {
  const [failed,setFailed] = useState(false);
  return movie.posterUrl && !failed ? <img className={className} src={movie.posterUrl} alt={movie.title} loading={eager?'eager':'lazy'} onError={()=>setFailed(true)} width={240} height={360}/> : <span className={'cine-poster-fallback '+className}><Film aria-hidden="true"/>{movie.title}</span>;
}

function WordTitle({text}) {
  return <h1 className="cine-film-title display-wide">{text.split(' ').map((word,i)=><span key={i}>{i>0?' ':''}<span className="hero-word hero-word-in"><span style={{'--i':i}}>{word}</span></span></span>)}</h1>;
}

function Featured({movies,showtimes,reference,onPreviewMovie,stopped,setStopped}) {
  const [index,setIndex]=useState(0);
  const [engaged,setEngaged]=useState(false);
  const nowKey=getVietnamDateKey(Date.now());
  const month=Number(nowKey.slice(5,7));
  const season=isCinemaSeason();
  const scheduled=showtimes.filter(s=>new Date(s.startAt).getTime()>Date.now());
  const nearest=scheduled[0]&&getVietnamDateKey(scheduled[0].startAt);
  const sameDay=scheduled.filter(s=>getVietnamDateKey(s.startAt)===nearest);
  const showing=reference ? movies : movies.filter(m=>sameDay.some(s=>s.movieId===m.id));
  const pool=showing.length?showing:movies;
  const selected = reference || DEMO ? REFERENCE_HERO.flatMap(id=>pool.find(m=>m.id===id)??[]) : [];
  const films=[...selected,...pool.filter(m=>!selected.includes(m))].slice(0,4).map(movie=>({kind:'film',id:movie.id,movie}));
  const thisMonth=[...movies].sort((a,b)=>(b.releaseDate||'').localeCompare(a.releaseDate||'')||a.title.localeCompare(b.title,'vi')).filter(m=>m.releaseDate?.startsWith(nowKey.slice(0,7)) && m.posterUrl).slice(0,8);
  const hot=season&&thisMonth.length>=4 ? [{kind:'hot',id:'monthly',month,movies:thisMonth,total:movies.filter(m=>m.releaseDate?.startsWith(nowKey.slice(0,7))).length}] : [];
  const slides=[...hot,...films];
  const slide=slides[index%Math.max(slides.length,1)];
  const movie=slide?.movie;
  const art=(reference||DEMO)&&movie&&referenceCatalogue.find(item=>item.id===movie.id);
  const still=slide?.kind==='hot'?'/reference-medi-cine/art/hero-bokeh.webp':movie?.backdropUrl||art?.backdropUrl||movie?.posterUrl;
  const times=movie?sameDay.filter(s=>s.movieId===movie.id):[];
  useEffect(()=>{
    if(stopped||engaged||slides.length<2||window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)return;
    const timer=window.setInterval(()=>setIndex(i=>(i+1)%slides.length),7000);
    return ()=>window.clearInterval(timer);
  },[stopped,engaged,slides.length]);
  const show=(i)=>setIndex((i+slides.length)%slides.length);
  if (!slide) return <section className="cine-hero cine-hero-empty"><div className="content-container cine-hero-copy"><Film size={48} aria-hidden="true"/><h1>Điện ảnh, ngay trong tầm tay</h1><p>Khám phá các bộ phim và chọn suất chiếu phù hợp tại rạp.</p><Button asChild><Link to="/movies">Khám phá phim <ArrowRight size={18}/></Link></Button></div></section>;
  return <section className={'cine-hero cine-source-hero '+(season?'cine-season-hero':'')+(slide.kind==='hot'?' cine-hero-hot':'')} aria-label="Phim nổi bật" aria-roledescription="carousel" data-stopped={stopped||undefined}
    onMouseEnter={()=>setEngaged(true)} onMouseLeave={()=>setEngaged(false)} onFocus={()=>setEngaged(true)} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setEngaged(false);}}>
    <div className="hero-stage cine-stage" aria-hidden="true">{still&&<div key={slide.id} className="cine-stage-layer hero-wipe"><img src={still} alt="" className="cine-hero-backdrop hero-settle"/><div className={'cine-source-shade '+(slide.kind==='hot'?'hero-shade-hot':'hero-shade')}/></div>}</div>
    {season&&<SeasonalHero stopped={stopped}/>}
    <div className="content-container cine-hero-zone hero-zone">
      <div key={slide.id} className="cine-hero-panel">
        {slide.kind==='hot'?<div className="cine-hot-grid">
          <div className="cine-hot-intro">
            <h1 className="display-wide"><span className="neon">Phim hot</span><span className="neon neon-teal">tháng {slide.month}</span></h1>
            <p className="cine-enter">{slide.total} phim đang chiếu ra mắt trong tháng này. Chọn một áp phích để xem lịch và đặt vé.</p>
            <Button className="sweep cine-enter" asChild><Link to={reference?'#now-showing':'/movies?status=now_showing'}><Ticket size={19}/> Chọn phim</Link></Button>
          </div>
          <ul className="cine-stamp-grid">{slide.movies.map((item,i)=><li key={item.id}>
            {reference?<button className="stamp cine-stamp" onClick={()=>onPreviewMovie(item)} style={{'--r':TILTS[i]+'deg','--i':i}} aria-label={item.title}><PosterPicture movie={item} eager/></button>:<Link className="stamp cine-stamp" to={'/movies/'+item.id} style={{'--r':TILTS[i]+'deg','--i':i}} aria-label={item.title}><PosterPicture movie={item} eager/></Link>}
          </li>)}</ul>
        </div>:<div className="cine-film-copy">
          <p className="cine-feature-label cine-enter">{nearest===nowKey||!nearest?<><Film size={18}/> Đang chiếu</>:<>Chưa còn suất hôm nay. Suất gần nhất: <strong>{day(times[0]?.startAt||scheduled[0]?.startAt)}</strong></>}</p>
          <WordTitle text={movie.title}/>
          <div className="cine-hero-meta cine-enter">{movie.ageRating&&<span className="cine-age">{movie.ageRating}</span>}{movie.durationMinutes&&<span>{duration(movie.durationMinutes)}</span>}{movie.genres?.length>0&&<span>{movie.genres.map(g=>g.name).join(', ')}</span>}{movie.releaseDate&&<span>Khởi chiếu {movie.releaseDate.split('-').reverse().join('/')}</span>}</div>
          {(movie.synopsis||art?.synopsis)&&<p className="cine-hero-description cine-enter">{movie.synopsis||art.synopsis}</p>}
          {!reference&&times.length>0&&<div className="cine-showtime-zone cine-enter"><div className="flex items-baseline gap-3"><h2>Suất chiếu {nearest===nowKey?'hôm nay':day(times[0].startAt)}</h2><small>{times.length} suất</small></div><ul>{times.slice(0,5).map(s=><li key={s.id}><Link to={'/showtimes/'+s.id+'/seats'} className="cine-hero-showtime"><strong>{time(s.startAt)}</strong><span>{s.format}</span></Link></li>)}</ul></div>}
          <Button className="sweep cine-enter" asChild={!reference} {...(reference?{onClick:()=>onPreviewMovie(movie)}:{})}>{reference?<><Film size={18}/> Chi tiết phim</>:<Link to={'/movies/'+movie.id}><Ticket size={19}/> Đặt vé</Link>}</Button>
        </div>}
      </div>
      {slides.length>1&&<div className="cine-source-pickers" aria-label="Chọn phim hoặc mục nổi bật">
        <ul onKeyDown={e=>{if(['ArrowRight','ArrowDown','ArrowLeft','ArrowUp'].includes(e.key)){e.preventDefault();const next=(index+(['ArrowRight','ArrowDown'].includes(e.key)?1:-1)+slides.length)%slides.length;show(next);e.currentTarget.querySelectorAll('button')[next]?.focus();}}}>{slides.map((item,i)=><li key={item.id}><button title={item.kind==='hot'?'Phim hot tháng '+item.month:item.movie.title} aria-label={item.kind==='hot'?'Phim hot tháng '+item.month:item.movie.title} aria-current={item.id===slide.id||undefined} onClick={()=>show(i)}>
          {item.kind==='hot'?<span className="cine-hot-thumb">{item.month}</span>:<PosterPicture movie={item.movie} eager/>}
          {item.id===slide.id&&<span key={slide.id+'-progress'} className="hero-clock" style={{animationPlayState:engaged||stopped?'paused':'running'}}/>}
        </button></li>)}</ul>
        <button className="cine-motion-stop" type="button" aria-label={stopped?'Tiếp tục tự chuyển':'Dừng tự chuyển'} aria-pressed={stopped} onClick={()=>setStopped(v=>!v)}>{stopped?<Play size={18}/>:<Pause size={18}/>}</button>
      </div>}
    </div>
  </section>;
}

function MovieRail({id,title,status,query,reference,onPreviewMovie,drift}) {
  const list=useRef(null),drag=useRef(null),moved=useRef(false),engaged=useRef(false);
  const [edges,setEdges]=useState({start:true,end:false});
  const movies=[...(query.data?.data??[])].sort((a,b)=>(status==='coming_soon'?1:-1)*(a.releaseDate||'').localeCompare(b.releaseDate||'')||a.title.localeCompare(b.title,'vi'));
  useEffect(()=>{
    const el=list.current;if(!el)return;
    const measure=()=>setEdges({start:el.scrollLeft<=1,end:el.scrollLeft+el.clientWidth>=el.scrollWidth-1});
    measure();el.addEventListener('scroll',measure,{passive:true});const obs=typeof ResizeObserver==='function'?new ResizeObserver(measure):null;obs?.observe(el);
    return()=>{el.removeEventListener('scroll',measure);obs?.disconnect();};
  },[movies.length]);
  useEffect(()=>{
    if(!drift||window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)return;
    const timer=window.setInterval(()=>{const el=list.current;if(!el||engaged.current||el.getBoundingClientRect().top>innerHeight||el.getBoundingClientRect().bottom<0)return;const item=el.querySelector('li');if(item)el.scrollBy({left:el.scrollLeft+el.clientWidth>=el.scrollWidth-2?-el.scrollLeft:item.offsetWidth+24,behavior:'smooth'});},6500);
    return()=>window.clearInterval(timer);
  },[drift]);
  const scroll=(direction)=>list.current?.scrollBy({left:direction*list.current.clientWidth,behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches?'auto':'smooth'});
  return <section className={'cine-rail band '+(status==='now_showing'?'band-teal':'band-nebula')} aria-labelledby={id}>
    <div className="cine-rail-heading"><h2 id={id} className={'display-wide heading-rule '+(status==='now_showing'?'heading-rule-moss':'')}>{title}</h2>
      <div className="flex flex-wrap items-center gap-3">{reference?<span className="text-muted-foreground">{movies.length} phim</span>:<Link className="cine-inline-link" to={'/movies?status='+status}>Xem tất cả {query.data?.meta?.totalItems||movies.length} phim</Link>}
      <div className="cine-rail-controls"><button type="button" onClick={()=>scroll(-1)} disabled={edges.start} aria-label={'Xem các phim trước: '+title}><ChevronLeft size={22}/></button><button type="button" onClick={()=>scroll(1)} disabled={edges.end} aria-label={'Xem các phim sau: '+title}><ChevronRight size={22}/></button></div></div>
    </div>
    {query.isPending?<LoadingState label="Đang tải phim..."/>:query.isError?<ErrorState message="Không thể tải danh sách phim." onRetry={()=>query.refetch()}/>:movies.length? <ul ref={list} className="cine-rail-list" onPointerEnter={()=>{engaged.current=true;}} onPointerLeave={()=>{engaged.current=false;drag.current=null;}} onFocus={()=>{engaged.current=true;}} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))engaged.current=false;}} onPointerDown={e=>{if(e.pointerType==='mouse'){moved.current=false;drag.current={x:e.clientX,scroll:e.currentTarget.scrollLeft};}}} onPointerMove={e=>{if(!drag.current||!(e.buttons&1))return;const delta=e.clientX-drag.current.x;if(Math.abs(delta)>6){moved.current=true;e.currentTarget.scrollLeft=drag.current.scroll-delta;}}} onPointerUp={()=>{drag.current=null;}} onClickCapture={e=>{if(moved.current){e.preventDefault();e.stopPropagation();moved.current=false;}}}>{movies.map(movie=><li key={movie.id}><MovieCard movie={movie} onSelectMovie={reference?onPreviewMovie:undefined}/></li>)}</ul>:<p className="text-muted-foreground py-5">Hiện chưa có phim trong danh mục này.</p>}
  </section>;
}

export function HomePage() {
  const [params]=useSearchParams();const reference=params.get('catalogue')==='medi-cine';
  const showing=useMovies('now_showing',reference),soon=useMovies('coming_soon',reference);
  const schedule=useQuery({queryKey:['cine-home','showtimes'],queryFn:()=>fetchPublicShowtimes({page:1,pageSize:50}),enabled:!reference,staleTime:30_000});
  const [stopped,setStopped]=useState(false),[selectedMovie,setSelectedMovie]=useState(null);const detail=useRef(null);
  const previewMovie=movie=>{setSelectedMovie(movie);detail.current?.showModal();};
  return <div className="cine-home">{reference&&<div className="cine-reference-banner">Đang xem dữ liệu phim mẫu Medi-Cine · Chỉ để so sánh giao diện · <Link to="/">Trở về dữ liệu Cinebook</Link></div>}
    {showing.isPending?<div className="content-container py-24"><LoadingState label="Đang tải phim nổi bật..."/></div>:showing.isError?<div className="content-container py-24"><ErrorState message="Không thể tải phim nổi bật." onRetry={()=>showing.refetch()}/></div>:<Featured movies={showing.data?.data??[]} showtimes={schedule.data?.data??[]} reference={reference} onPreviewMovie={previewMovie} stopped={stopped} setStopped={setStopped}/>}
    <div className="content-container cine-home-body">
      <MovieRail id="now-showing" title="Phim đang chiếu" status="now_showing" query={showing} reference={reference} onPreviewMovie={previewMovie} drift={!stopped}/>
      <MovieRail id="coming-soon" title="Phim sắp chiếu" status="coming_soon" query={soon} reference={reference} onPreviewMovie={previewMovie} drift={!stopped}/>
      <RankedMovies movies={showing.data?.data??[]} reference={reference} onPreviewMovie={previewMovie}/>
      {!reference&&<ReferenceServices/>}
    </div>
    <dialog ref={detail} className="cine-reference-detail" onClose={()=>setSelectedMovie(null)}>{selectedMovie&&<div className="grid gap-4 p-6"><div className="flex items-start justify-between gap-4"><h2 className="film-title text-2xl">{selectedMovie.title}</h2><Button variant="outline" onClick={()=>detail.current?.close()}>Đóng</Button></div><PosterPicture movie={selectedMovie} className="max-h-72 w-auto rounded-control object-contain mx-auto"/><p>{selectedMovie.synopsis}</p><p className="text-muted-foreground">Phim mẫu Medi-Cine · chưa liên kết với suất chiếu Cinebook.</p></div>}</dialog>
  </div>;
}
