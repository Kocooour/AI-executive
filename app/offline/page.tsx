export default function OfflinePage() {
  return (
    <main className="offlinePage">
      <div>
        <span className="offlineIcon" aria-hidden="true" />
        <h1>Jste offline</h1>
        <p>
          Lumi se znovu připojí a synchronizuje, až bude zařízení online.
        </p>
        <a href="/">Zkusit znovu</a>
      </div>
    </main>
  );
}
