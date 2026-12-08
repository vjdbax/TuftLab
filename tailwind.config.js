/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        studio: {
          950: '#0a0e13',
          900: '#0d1117',
          850: '#0e131a',
          800: '#151b24',
        },
      },
    },
  },
  plugins: [],
};
