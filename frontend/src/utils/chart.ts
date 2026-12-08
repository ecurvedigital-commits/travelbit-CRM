/**
 * Chart colours. Categorical slots come from a palette validated for colour-blind
 * separation. Each source keeps its slot no matter which filters are applied;
 * anything beyond the 7 slots folds into "Other".
 */
const LIGHT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2'];
export const SOURCE_SLOTS = ['WEBSITE_FORM', 'GOOGLE_ADS', 'WHATSAPP', 'CALL', 'INSTAGRAM', 'WHATSAPP_CLICK', 'FACEBOOK'];

export function useChartTheme() {
  return {
    dark: false,
    series: LIGHT,
    single: '#0E4A3F', // one-series marks: brand forest
    other: '#94A3B8',
    grid: '#EEF2F6',
    axis: '#64748B',
    surface: '#FFFFFF',
    sourceColor: (s: string) => {
      const i = SOURCE_SLOTS.indexOf(s);
      return i >= 0 ? LIGHT[i] : '#94A3B8';
    },
  };
}

export const tooltipStyle = (_dark = false) => ({
  contentStyle: {
    borderRadius: 12,
    border: '1px solid #E2E8F0',
    background: '#fff',
    fontSize: 12,
    color: '#0F172B',
    boxShadow: '0 10px 28px rgba(15,23,43,0.12)',
    animation: 'popIn 180ms cubic-bezier(0.16, 1, 0.3, 1)',
  },
  labelStyle: { fontWeight: 700, color: '#0F172B' },
  cursor: { fill: 'rgba(8,52,44,0.06)' },
});
