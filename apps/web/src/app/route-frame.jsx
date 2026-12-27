import { useEffect, useRef } from 'react';
import { Outlet, useLocation, useNavigation } from 'react-router';
import { LoadingState } from '../components/async-state.jsx';

export function RouteFrame() {
  const location = useLocation();
  const previous = useRef(location.pathname);
  const navigation = useNavigation();
  useEffect(() => {
    if (previous.current !== location.pathname) {
      document.getElementById('main-content')?.focus();
      previous.current = location.pathname;
    }
  }, [location.pathname]);
  return (
    <>
      {navigation.state !== 'idle' && <LoadingState label="Đang chuyển trang…" />}
      <Outlet />
    </>
  );
}
