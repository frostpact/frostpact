/** @type {import('tailwindcss').Config} */
// The Frost palette: ice navy as the primary colour, ice blue as the accent.
export default {
  content: ['./admin.html', './portal.html', './src/**/*.{ts,tsx}'],
  darkMode: ['class', '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        primary: {
          DEFAULT: '#0B2E4F',
          50: '#EEF4F9',
          100: '#D8E6F1',
          200: '#B0CCE3',
          300: '#7FAACC',
          400: '#4D85B1',
          500: '#235F92',
          600: '#123F68',
          700: '#0B2E4F',
          800: '#08223B',
          900: '#041627',
        },
        accent: {
          DEFAULT: '#5BC0F2',
          50: '#ECF8FE',
          100: '#D3EFFC',
          200: '#A8DFF9',
          300: '#5BC0F2',
          400: '#36A9E6',
          500: '#1D8DCB',
          600: '#1772A6',
          700: '#135A83',
        },
        surface: {
          DEFAULT: 'rgb(var(--surface) / <alpha-value>)',
          page: 'rgb(var(--page) / <alpha-value>)',
          muted: 'rgb(var(--muted) / <alpha-value>)',
        },
        line: {
          DEFAULT: 'rgb(var(--line) / <alpha-value>)',
          strong: 'rgb(var(--line-strong) / <alpha-value>)',
        },
        ink: {
          DEFAULT: 'rgb(var(--ink) / <alpha-value>)',
          muted: 'rgb(var(--ink-muted) / <alpha-value>)',
          faint: 'rgb(var(--ink-faint) / <alpha-value>)',
        },
        info: '#D3EFFC',
        warning: '#FFEABA',
        // Dark enough for white text and for text on the light surfaces (4.5:1); the dark theme lightens the text.
        danger: '#BF3438',
        success: '#2FB36F',
        // Attendance states of an occurrence (the matrix and the "last 8 events" dots).
        att: { present: '#1D76B3', going: '#8FD0F5', notgoing: '#F0565A', noanswer: '#DCE6EF' },
      },
      fontFamily: {
        display: ['Manrope Variable', 'ui-sans-serif', 'system-ui'],
        sans: ['Inter Variable', 'ui-sans-serif', 'system-ui'],
      },
      borderRadius: { xl: '14px', '2xl': '16px', '3xl': '24px' },
      boxShadow: {
        card: '0 1px 2px rgba(11,46,79,0.04), 0 6px 20px -8px rgba(11,46,79,0.12)',
        pop: '0 12px 40px -12px rgba(11,46,79,0.25)',
      },
    },
  },
  plugins: [],
};
