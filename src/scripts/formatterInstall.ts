export function enhanceFormatterInstall(root: ParentNode) {
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  for (const figure of root.querySelectorAll<HTMLElement>(
    '[data-formatter-install]:not([data-install-init])',
  )) {
    figure.dataset.installInit = 'true';
    if (motion.matches || !('IntersectionObserver' in window)) continue;

    const replay = figure.querySelector<HTMLButtonElement>('.li-replay')!;
    replay.hidden = false;
    figure.dataset.phase = 'before';
    let timers: number[] = [];

    function play() {
      observer.disconnect();
      timers.forEach((timer) => window.clearTimeout(timer));
      figure.dataset.phase = motion.matches ? 'passed' : 'before';
      if (motion.matches) return;

      // Hold each change long enough to read it. The dependency tree stays put.
      const steps = [
        ['upgrade', 850],
        ['warning', 2100],
        ['passed', 3550],
      ] as const;
      timers = steps.map(([phase, delay]) =>
        window.setTimeout(() => {
          figure.dataset.phase = motion.matches ? 'passed' : phase;
        }, delay),
      );
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && entry.intersectionRatio >= 0.5) play();
      },
      { threshold: 0.5 },
    );
    observer.observe(figure);
    replay.addEventListener('click', play);
  }
}
