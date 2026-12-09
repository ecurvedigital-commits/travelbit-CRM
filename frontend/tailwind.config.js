/** TravelBit brand tokens – extracted from travelbitholidays.co */
/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  // The CRM is light-only. 'class' mode (the 'dark' class is never set, see main.tsx) stops the
  // dark: styles from switching on by themselves when the computer is in dark mode.
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        saffron: { DEFAULT: '#FEA116', dark: '#FA8B00', 50: '#FFF8EE', 100: '#FFEFD6', 600: '#E08A00', 700: '#B45309' },
        forest: { DEFAULT: '#08342C', hover: '#093027', text: '#1E3A34', 600: '#0E4A3F', 400: '#2F6B5E' },
        navy: { DEFAULT: '#0F172B', 800: '#0B1726', 700: '#16213A', 600: '#1E2A45' },
        mint: { DEFAULT: '#DCECE5', soft: 'rgba(8,52,44,0.08)' },
        wa: { DEFAULT: '#25D366', from: '#16A34A', to: '#07803A' },
        page: '#F8FAFC',
        sky: { light: '#F1F8FF' },
        ink: { DEFAULT: '#0F172B', body: '#475569', muted: '#64748B', faint: '#94A3B8', line: '#E2E8F0' },
        danger: '#DC3545',
        success: '#198754',
      },
      fontFamily: {
        sans: ['Heebo', 'system-ui', 'sans-serif'],
        display: ['Montserrat', 'Heebo', 'sans-serif'],
        serif: ['"Playfair Display"', 'Georgia', 'serif'],
      },
      backgroundImage: {
        saffron: 'linear-gradient(135deg, #FEA116 0%, #FA8B00 100%)',
        wa: 'linear-gradient(135deg, #16A34A 0%, #07803A 100%)',
      },
      boxShadow: {
        card: '0 1px 2px rgba(15,23,43,.04)',
        lift: '0 8px 24px rgba(15,23,43,.08)',
      },
      borderRadius: { card: '16px' },
    },
  },
  plugins: [],
};
