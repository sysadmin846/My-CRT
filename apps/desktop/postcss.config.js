import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = fileURLToPath(new URL('.', import.meta.url));

export default {
  plugins: {
    tailwindcss: { config: path.join(appRoot, 'tailwind.config.js') },
    autoprefixer: {},
  },
};

