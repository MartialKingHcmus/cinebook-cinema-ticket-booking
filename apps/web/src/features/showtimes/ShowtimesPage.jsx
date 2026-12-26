import { ShowtimesDiscoverySection } from './ShowtimesDiscoverySection.jsx';

export function ShowtimesPage({ cinemaId, onSelectShowtime } = {}) {
  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <h1 className="film-title text-heading-lg text-foreground sm:text-heading-xl">
          Lịch chiếu theo rạp
        </h1>
        <p className="text-small text-muted-foreground">
          Lọc suất chiếu theo rạp, ngày Việt Nam, định dạng 2D/3D/IMAX và khung giờ để chọn ghế.
        </p>
      </header>
      <ShowtimesDiscoverySection
        cinemaId={cinemaId}
        syncUrl
        onSelectShowtime={onSelectShowtime}
        heading="Danh sách suất chiếu"
      />
    </div>
  );
}
