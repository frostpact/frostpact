import { Wordmark } from './TopBar';

/** What the page shows while the person is being read. */
export default function Splash() {
  return (
    <div className="min-h-screen grid place-items-center bg-surface-page" aria-busy="true">
      <Wordmark size={30} />
    </div>
  );
}
