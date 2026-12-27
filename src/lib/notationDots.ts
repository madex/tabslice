// SMuFL symbols for note duration and articulation, separate from repeat signs.
const AUGMENTATION = '\uE1E7';
const STACCATO_ABOVE = '\uE4A2';
const STACCATO_BELOW = '\uE4A3';

function positionStaccato(text: SVGTextElement, space: number, lines: Set<number>) {
  const group = text.parentNode as SVGGElement;
  const y = group.transform.baseVal.getItem(0).matrix.f;
  // alphaTab uses the "above" symbol on either side of the chord. Determine
  // the side from the noteheads, leaving stacked articulations in their order.
  const origin = text.textContent === STACCATO_ABOVE ? -1 : 1;
  // Bravura's staccato diameter is 0.336 spaces at full size; alphaTab uses 75%.
  const original = y + origin * 0.336 * 0.75 * space / 2;
  let nearest: number | undefined;
  for (const glyph of group.parentElement!.querySelectorAll('g.at > text')) {
    if (!/^[\uE0A0-\uE0FF]$/.test(glyph.textContent ?? '')) continue;
    const parent = glyph.parentNode;
    if (!(parent instanceof SVGGElement) || !parent.transform.baseVal.numberOfItems) continue;
    const head = parent.transform.baseVal.getItem(0).matrix.f;
    if (nearest === undefined || Math.abs(head - original) < Math.abs(nearest - original)) nearest = head;
  }
  const direction = nearest === undefined ? origin : original < nearest ? -1 : 1;
  let center = original;
  if (nearest !== undefined && Math.abs(original - nearest) < space) {
    center = nearest + direction * space;
  }
  if (lines.has(Math.round(center))) center += direction * space / 2;

  // Staccato glyphs are bottom/top anchored. Draw an explicit centered disk
  // so font hinting cannot shift the mark back onto a staff line.
  const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  circle.setAttribute('class', 'tabslice-staccato');
  circle.setAttribute('cy', String(center - y));
  circle.setAttribute('r', String(space * 0.23));
  const fill = text.getAttribute('fill');
  if (fill) circle.setAttribute('fill', fill);
  text.replaceWith(circle);
}

function enhanceDots(svg: SVGSVGElement) {
  const staccatos: SVGTextElement[] = [];
  const chords = new Map<Element, Map<number, SVGTextElement[]>>();
  let durationDot: SVGTextElement | undefined;
  for (const text of svg.querySelectorAll<SVGTextElement>('g.at > text')) {
    const symbol = text.textContent;
    if (symbol !== AUGMENTATION && symbol !== STACCATO_ABOVE && symbol !== STACCATO_BELOW) continue;
    const group = text.parentNode;
    if (!(group instanceof SVGGElement) || group.transform.baseVal.numberOfItems !== 1) continue;
    if (symbol !== AUGMENTATION) {
      staccatos.push(text);
      continue;
    }

    // Keep alphaTab's original pitch even on a line. Only add horizontal
    // spacing for additional dots at the same pitch of a chord.
    durationDot = text;
    const beat = group.parentElement!;
    const y = group.transform.baseVal.getItem(0).matrix.f;
    const pitches = chords.get(beat) ?? new Map<number, SVGTextElement[]>();
    const dots = pitches.get(y) ?? [];
    dots.push(text);
    pitches.set(y, dots);
    chords.set(beat, pitches);
  }

  // alphaTab draws staccatos at 75% of the four-space music em.
  const sample = staccatos[0] ?? durationDot;
  if (!sample) return;
  const space = parseFloat(getComputedStyle(sample).fontSize) / (staccatos.length ? 3 : 4);
  for (const pitches of chords.values()) {
    // Adjacent notes can be only half a space apart. Their dots must not merge.
    const rows = [...pitches.keys()].sort((a, b) => a - b);
    if (rows.some((y, i) => i > 0 && y - rows[i - 1] < 0.75 * space)) continue;
    for (const dots of pitches.values()) {
      dots.forEach((text, column) => {
        text.setAttribute('transform', 'scale(1.5)');
        if (column) text.setAttribute('x', `${column * 0.04}em`);
      });
    }
  }
  if (!staccatos.length) return;
  const lineCenters = new Set<number>();
  for (const rect of svg.querySelectorAll('rect')) {
    const height = rect.height.baseVal.value;
    const middle = rect.y.baseVal.value + height / 2;
    if (rect.width.baseVal.value > 5 * height) {
      lineCenters.add(Math.round(middle));
    } else if (Math.abs(height - space * (4 + 1.5 / 9)) < 0.1) {
      // The first system combines staff lines and attribution in one path.
      // Its five lines can still be located from the height of the barlines.
      for (let i = -2; i <= 2; i++) lineCenters.add(Math.round(middle + i * space));
    }
  }

  for (const text of staccatos) positionStaccato(text, space, lineCenters);
}

// alphaTab inserts complete SVG fragments, including lazy pages after renderFinished.
export function observeNotationDots(mount: HTMLElement) {
  const observer = new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node instanceof SVGSVGElement && node.matches('.at-surface-svg')) enhanceDots(node);
        else node.querySelectorAll<SVGSVGElement>('svg.at-surface-svg').forEach(enhanceDots);
      }
    }
  });
  observer.observe(mount, {childList: true, subtree: true});
  return observer;
}
