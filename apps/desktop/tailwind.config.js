/** @type {import('tailwindcss').Config} */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = fileURLToPath(new URL('.', import.meta.url));
const toPosixPath = (value) => value.replace(/\\/g, '/');

export default {
  content: [
    toPosixPath(path.join(appRoot, 'index.html')),
    toPosixPath(path.join(appRoot, 'src/**/*.{js,ts,jsx,tsx}')),
  ],
  theme: {
    extend: {},
  },
  plugins: [],
};

