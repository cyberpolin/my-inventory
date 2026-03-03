export function ConfigErrorScreen({
  missingVars,
  version,
}: {
  missingVars: string[];
  version: string;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--bg)] px-6 py-10">
      <section className="w-full max-w-2xl rounded-[1rem] border border-[var(--border)] bg-[var(--surface)] p-8 shadow-[var(--shadow)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs uppercase tracking-[0.35em] text-[var(--text-muted)]">Deployment misconfigured</p>
          <p className="rounded-full border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-1 text-xs uppercase tracking-[0.2em] text-[var(--text-muted)]">
            v{version}
          </p>
        </div>
        <h1 className="mt-4 text-4xl font-semibold tracking-[-0.04em] text-[var(--text)]">
          Missing environment variables.
        </h1>
        <p className="mt-4 text-sm leading-6 text-[var(--text-muted)]">
          This deployment is missing the server configuration required for image uploads. Add the variables below in the hosting environment and redeploy.
        </p>
        <div className="mt-6 rounded-[0.875rem] border border-[var(--border)] bg-[var(--surface-muted)] p-4">
          <p className="text-xs uppercase tracking-[0.25em] text-[var(--text-muted)]">Required variables</p>
          <ul className="mt-3 space-y-2 text-sm text-[var(--text)]">
            {missingVars.map((item) => (
              <li key={item} className="rounded-[0.65rem] border border-[var(--border)] bg-white px-3 py-2">
                {item}
              </li>
            ))}
          </ul>
        </div>
      </section>
    </main>
  );
}
