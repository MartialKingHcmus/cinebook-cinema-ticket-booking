import '../styles/cinema-section-divider.css';

function DoubleRule() {
  return (
    <span
      aria-hidden="true"
      className="min-w-[24px] flex-1 border-y border-foreground/40 h-[5px]"
    />
  );
}

export function CinemaSectionDivider({ id, title, children }) {
  return (
    <div className="cinema-divider">
      <div className="flex w-full items-center gap-4">
        <DoubleRule />
        <h2
          id={id}
          className="whitespace-nowrap text-xl min-[440px]:text-2xl md:text-3xl font-extrabold uppercase tracking-[0.14em]"
        >
          {title}
        </h2>
        <DoubleRule />
      </div>
      {children && <div className="cinema-ribbon">{children}</div>}
    </div>
  );
}
