import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Film } from 'lucide-react';
import { HeroSleigh } from './medicine-season/HeroSleigh';

const ART='/reference-medi-cine/art/';
const PICKS=['31c8deca-29ad-5c51-906b-bffb1bc1e481','eed1a567-9bc3-5773-854f-4cf5fa9f383a','4a642660-638c-586a-9192-c04cf3880769','672f9d17-ab5d-5364-860f-a8d2ab02e7bd','7ec978d8-fa65-516f-b259-aef10e71e87b'];
const SERVICES=[
  {id:'phong-imax',title:'Phòng IMAX',text:'Khám phá các suất chiếu theo định dạng tại rạp Cinebook.',image:'service-imax.webp',to:'/showtimes?format=IMAX',label:'Xem suất chiếu IMAX'},
  {id:'ghe-doi',title:'Ghế đôi',text:'Chọn ghế phù hợp trên sơ đồ phòng chiếu, xem trước góc nhìn trong quá trình đặt vé.',image:'service-duo.webp',to:'/showtimes',label:'Chọn suất chiếu'},
  {id:'bap-nuoc',title:'Bắp nước và combo',text:'Thêm combo bắp nước yêu thích trong bước xác nhận đặt vé.',image:'service-corn.webp',to:'/movies',label:'Chọn phim'},
  {id:'ve-qr',title:'Vé điện tử QR',text:'Tra cứu đơn đặt và xuất trình vé điện tử hợp lệ khi đến rạp.',image:'service-ticket.webp',to:'/bookings',label:'Tra cứu vé'},
];

let sleighHasFlown=false;
export function SeasonalHero({stopped}) {
  const [fly]=useState(()=>!sleighHasFlown);
  useEffect(()=>{if(fly)sleighHasFlown=true;},[fly]);
  return <><div aria-hidden="true" className="cine-ridge"/><div className="cine-snow" aria-hidden="true" data-stopped={stopped||undefined}>{Array.from({length:30},(_,i)=><i key={i} style={{left:((i*37+11)%100)+'%',animationDelay:-(i%13)+'s',animationDuration:(8+i%5)+'s',width:(2+i%4)+'px',height:(2+i%4)+'px'}}/>)}</div><HeroSleigh fly={fly&&!stopped} wait={false}/></>;
}

export function RankedMovies({movies,reference,onPreviewMovie}) {
  const picked=PICKS.flatMap(id=>movies.find(m=>m.id===id)??[]);
  if(picked.length<3)return null;
  return <section aria-labelledby="rank-h" className="band band-dusk cine-ranks">
    <h2 id="rank-h" className="display-wide heading-rule">Rạp chọn cho tháng {new Date().getMonth()+1}</h2><p className="text-muted-foreground mt-3">Tuyển tập phim đề cử để khám phá, không xếp hạng theo lượt đặt vé.</p>
    <ol>{picked.map((movie,i)=>{const content=<><div className="cine-rank-visual"><svg className="rank-digit" viewBox="0 0 160 200" aria-hidden="true"><text x="0" y="192">{i+1}</text><text x="0" y="192" className="rank-fill">{i+1}</text></svg><div className="rank-poster">{movie.posterUrl?<img src={movie.posterUrl} alt="" loading="lazy"/>:<Film aria-hidden="true"/>}</div></div><div className="cine-rank-label"><h3>{movie.title}</h3><p>{movie.genres?.[0]?.name}</p></div></>;
      return <li key={movie.id}>{reference?<button className="rank cine-rank-link" onClick={()=>onPreviewMovie(movie)}>{content}</button>:<Link className="rank cine-rank-link" to={'/movies/'+movie.id}>{content}</Link>}</li>;})}</ol>
  </section>;
}
export function ReferenceServices(){
  const [roomy,setRoomy]=useState(()=>Boolean(window.matchMedia?.('(min-width:1024px) and (min-height:608px) and (prefers-reduced-motion:no-preference)')?.matches));
  const [active,setActive]=useState(0);const host=useRef(null),sticky=useRef(null),list=useRef(null);
  useEffect(()=>{const mq=window.matchMedia?.('(min-width:1024px) and (min-height:608px) and (prefers-reduced-motion:no-preference)');if(!mq)return;const update=()=>setRoomy(mq.matches);mq.addEventListener('change',update);return()=>mq.removeEventListener('change',update);},[]);
  useEffect(()=>{if(!roomy)return;let frame=0;const read=()=>{frame=0;const a=host.current?.getBoundingClientRect(),b=sticky.current?.getBoundingClientRect();if(!a||!b||a.height<=b.height)return;const way=Math.min(.999,Math.max(0,(b.top-a.top)/(a.height-b.height)))*SERVICES.length;const i=Math.floor(way);setActive(i);Array.from(list.current?.children??[]).forEach((el,n)=>el.style.setProperty('--done',String(n<i?1:n===i?Math.max(.04,way-i):0)));};const ask=()=>{frame ||= requestAnimationFrame(read);};read();window.addEventListener('scroll',ask,{passive:true});window.addEventListener('resize',ask);return()=>{cancelAnimationFrame(frame);window.removeEventListener('scroll',ask);window.removeEventListener('resize',ask);};},[roomy]);
  if(!roomy)return <section id="dich-vu" className="cine-service-gallery"><h2 className="display-wide heading-rule">Dịch vụ tại rạp</h2><ul>{SERVICES.map(service=><li key={service.id} id={service.id}><img src={ART+service.image} alt="" loading="lazy"/><h3>{service.title}</h3><p>{service.text}</p><Link className="cine-inline-link" to={service.to}>{service.label}</Link></li>)}</ul></section>;
  return <section ref={host} id="dich-vu" className="cine-service-walk">
    {SERVICES.map((service,i)=><span id={service.id} key={service.id} className="service-stop" aria-hidden="true" style={{'--at':(i+.4)/SERVICES.length}}/>)}
    <div ref={sticky} className="cine-service-sticky"><div><h2 className="display-wide heading-rule">Dịch vụ tại rạp</h2><ol ref={list}>{SERVICES.map((service,i)=><li key={service.id} className="service-step" data-active={i===active||undefined}><h3><button onClick={()=>document.getElementById(service.id)?.scrollIntoView({behavior:'smooth'})} type="button" aria-expanded={i===active}>{service.title}</button></h3><div className="service-text" inert={i!==active} style={{gridTemplateRows:i===active?'1fr':'0fr',opacity:i===active?1:0}}><div className="overflow-hidden"><p>{service.text}</p><Link className="cine-inline-link" to={service.to}>{service.label}</Link></div></div></li>)}</ol></div><div className="cine-service-pictures">{SERVICES.map((service,i)=><div key={service.id} className="service-picture" data-on={i===active||undefined}><img src={ART+service.image} alt="" loading="lazy"/></div>)}</div></div>
  </section>;
}
