export function AppShell({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow?: string;
  title?: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <main className="bg-canvas text-ink min-h-screen">
      <div
        className={`mx-auto flex w-full max-w-7xl flex-col gap-6 px-5 pb-6 sm:px-8 lg:px-10 ${
          title ? "pt-36" : "pt-24"
        }`}
      >
        {title && (
          <section className="rounded-[2.2rem] py-5 lg:py-6">
            <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
              <div>
                {eyebrow && <p className="sr-only">{eyebrow}</p>}
                <h1 className="text-ink mt-3 text-3xl font-semibold tracking-[-0.035em] sm:text-4xl">
                  {title}
                </h1>
              </div>
              {description && (
                <p className="text-muted max-w-md text-sm leading-6">
                  {description}
                </p>
              )}
            </div>
          </section>
        )}

        {children}
      </div>
    </main>
  );
}
