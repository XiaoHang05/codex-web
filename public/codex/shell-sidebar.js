import {mobileSidebarQuery} from './mobile-sidebar.js';

export function mountShellSidebar({ready}) {
  const sidebar = document.getElementById('sidebar');
  const toggleButton = document.getElementById('toggle-sidebar');
  const closeButton = document.getElementById('close-sidebar');
  const scrim = document.getElementById('sidebar-scrim');
  const mobile = matchMedia(mobileSidebarQuery);
  const shown = () => mobile.matches ? document.body.classList.contains('sidebar-open') : !document.body.classList.contains('sidebar-collapsed');
  function sync() {
    const visible = shown();
    sidebar.inert = !ready() || !visible;
    scrim.hidden = !mobile.matches || !visible;
    toggleButton.setAttribute('aria-expanded', String(visible));
  }
  function set(visible) {
    document.body.classList.toggle('sidebar-open', mobile.matches && visible);
    document.body.classList.toggle('sidebar-collapsed', !mobile.matches && !visible);
    sync();
  }
  const toggle = () => set(!shown());
  toggleButton.setAttribute('aria-controls', sidebar.id);
  toggleButton.addEventListener('click', () => {
    set(true);
    (mobile.matches ? closeButton : document.getElementById('search')).focus({preventScroll:true});
  });
  closeButton.addEventListener('click', () => {set(false);toggleButton.focus();});
  scrim.addEventListener('click', () => set(false));
  mobile.addEventListener('change', () => set(!mobile.matches));
  sync();
  return {mobile,set,sync,toggle};
}
