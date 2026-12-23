import { loadConfig } from '../config';
import { migrate } from './migrator';

migrate(loadConfig().databaseUrl)
  .then((files) => console.log(files.length ? `Applied: ${files.join(', ')}` : 'Database is up to date'))
  .catch((err) => {
    console.error(`Migration failed: ${err.message}`);
    process.exit(1);
  });
