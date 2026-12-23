// Privacy policy (also in PRIVACY.md at the repository root).

import { Screen, T, TopBar } from '@/ui';

const SECTIONS: [string, string][] = [
  [
    'What DeepWork stores',
    'A private account for your phone (no email or password from you: the app makes up a random one and keeps it in the phone\'s secure storage), the name you add, your goals, milestones, weekly rhythm, schedule, reminders and session history, your settings, and a log of assistant requests (the words you said or typed, the plan, and what was applied). This keeps your plan safe on the server and lets you undo assistant changes. A copy of your plan is also kept in the app\'s private storage on the phone, so your schedule, notifications and calls also work without internet.',
  ],
  [
    'Notifications and calls',
    'Your phone sets its own alarms from your plan and rings by itself, also without internet. No phone number is used. As a backup, the server keeps the times of your next notifications and calls and wakes the phone through Google Firebase Cloud Messaging. That message carries only a code and a time, never the name of what is due. To explain a call that did not come, the app also sends the server your phone\'s model, Android and app version, which permissions are on, and what its last notifications and calls did, with their titles. All of this is stored with your account and deleted with it.',
  ],
  [
    'Voice',
    'The microphone is only used while the assistant screen or a call is listening, and it stops by itself after a few quiet seconds. What you say to the assistant or during a call is sent to Groq to turn it into text, and to AssemblyAI when Groq is not sure or can\'t be reached. The recordings are not kept by DeepWork. Replies are spoken by ElevenLabs from the reply text, or by your phone\'s own voice.',
  ],
  [
    'The assistant',
    'To plan a change, answer you during a call, or suggest the steps of a goal, the text is sent to the language model provider (Groq or xAI) together with the parts of your plan it needs: names and times of your goals, sessions, schedule and reminders. It shows you a change before saving it, unless you switched on “Assistant applies by itself”. During a call it saves what you agreed to.',
  ],
  [
    'Updates',
    'The app looks at GitHub a few times a day whether there is a new version, and downloads it from there. GitHub sees your phone\'s internet address when it does, and nothing about you or your plan.',
  ],
  [
    'Where it lives',
    'Your data is stored in a Supabase database (Singapore region) with row-level security, so each account can only read its own rows. The phone\'s account is handled by Supabase as well. There are no advertising or tracking tools in the app.',
  ],
  [
    'Your choices',
    'Settings › Export everything gives you a copy of all your data. Settings › Delete all my data removes the phone\'s account and everything stored with it, right away and for good.',
  ],
  [
    'Contact',
    'Questions or requests: open an issue at github.com/soomroabdullah374-hub/Deepwork.',
  ],
];

export default function Privacy() {
  return (
    <Screen>
      <TopBar title="Privacy policy" />
      <T variant="h1">Privacy policy</T>
      <T tone="secondary">Last updated 23 December 2026.</T>
      {SECTIONS.map(([h, body]) => (
        <T key={h} variant="body">
          <T variant="label">{`${h}\n`}</T>
          {body}
        </T>
      ))}
    </Screen>
  );
}
