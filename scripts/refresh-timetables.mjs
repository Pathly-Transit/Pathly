#!/usr/bin/env node
// After a backend deploy: starts the daily timetable refresh now, so the files it saves (line
// pages, the trip planner's timetables) match the code just deployed instead of waiting for
// midnight. Takes a few minutes in the cloud; nothing here waits for it. Needs the Google Cloud
// CLI signed in to the project; without it the deploy still stands, and this says what to run.
import { execFileSync } from 'node:child_process';

const command = ['gcloud', 'scheduler', 'jobs', 'run', 'firebase-schedule-refreshGtfsStaticData-us-central1', '--location', 'us-central1', '--project', 'pathly-b7f0f'];
try {
  execFileSync(command[0], command.slice(1), { stdio: ['ignore', 'ignore', 'pipe'], shell: process.platform === 'win32' });
  console.log('\n✔ Started the timetable refresh. Line pages and trip plans are at full speed in about 5 minutes.');
} catch {
  console.warn('\n⚠ The deploy is done, but the timetable refresh could not be started. Until tonight\'s, line pages and trip plans may be slow. Run:');
  console.warn(`  ${command.join(' ')}`);
}
