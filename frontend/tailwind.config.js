/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,jsx,ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        canvas: "#0d0c14",
        surface: "#161521",
        raised: "#1e1d2d",
        edge: "#343247",
        ink: "#f7f5ff",
        muted: "#b5b2cb",
        accent: "#b7a7ff",
        primary: "#6847de",
      },
      fontFamily: {
        sans: ["Inter", "Segoe UI", "system-ui", "sans-serif"],
      },
    },
  },
  plugins: [],
}
