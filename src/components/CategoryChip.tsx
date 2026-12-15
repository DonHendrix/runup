import type { Category } from '../lib/category';

// Each category has its own color AND its own dot shape, so it never relies on color alone:
// VFR filled circle · MVFR ring · IFR square · LIFR diamond.
const SHAPE: Record<Category, string> = {
  VFR: '',
  MVFR: 'sh-mvfr',
  IFR: 'sh-ifr',
  LIFR: 'sh-lifr',
};

export function CategoryChip({ category, large = false }: { category: Category; large?: boolean }) {
  return (
    <span className={`chip ${large ? 'chip-lg' : ''} c-${category.toLowerCase()}`}>
      <i className={`dot ${SHAPE[category]}`} aria-hidden="true" />
      {category}
    </span>
  );
}
