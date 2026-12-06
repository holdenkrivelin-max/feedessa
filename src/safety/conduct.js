// The Feedessa Code of Conduct. One source of truth for the /conduct page, the signup summary, the
// in-app accept prompt and the rule keys moderators cite. Bump VERSION when the rules change in a way
// people should re-read; everyone is asked to accept the new version once.
const VERSION = '2026-12-06';

const SUMMARY = [
  'Say what you think. Unpopular opinions are welcome here; we moderate conduct, never viewpoints.',
  'Be who you are. No fake accounts, bots, impersonation or misleading identities.',
  'No fraud, scams, phishing or spam.',
  'No harassment, threats or publishing someone’s private information.',
  'Nothing illegal, no sexual content involving minors, and no intimate images shared without consent.',
];

// key -> rule. `severity` guides moderators; every action still needs a written reason.
const RULES = [
  { key: 'fraud', title: 'Fraud and scams', severity: 'high',
    text: 'Don’t try to trick people out of money, accounts or personal details. That includes fake giveaways, investment or crypto “opportunities”, phishing links, fake stores and payment scams.' },
  { key: 'impersonation', title: 'Impersonation and fake accounts', severity: 'high',
    text: 'Don’t pretend to be another person, brand or organization, and don’t run fake, automated or duplicate accounts to mislead people. Parody and fan accounts are fine when they say so clearly in the name or bio.' },
  { key: 'spam', title: 'Spam and manipulation', severity: 'medium',
    text: 'Don’t post the same thing over and over, mass-follow or mass-message people, or use links to push people somewhere they didn’t ask to go.' },
  { key: 'harassment', title: 'Harassment and threats', severity: 'high',
    text: 'Disagree as hard as you like, but don’t threaten, stalk, or target someone with repeated abuse, and don’t encourage others to. Threats of violence are removed and can end an account.' },
  { key: 'doxxing', title: 'Private information', severity: 'high',
    text: 'Don’t share someone’s home address, phone number, ID documents, financial details or other private information without their permission.' },
  { key: 'illegal', title: 'Illegal content and activity', severity: 'high',
    text: 'Don’t post content or offer goods and services that are illegal, such as selling drugs or weapons illegally, or sharing pirated material.' },
  { key: 'csam', title: 'Child sexual abuse material', severity: 'zero',
    text: 'Zero tolerance. Any sexual content involving minors is removed immediately, the account is banned, and it is reported to the National Center for Missing & Exploited Children (NCMEC) as the law requires. There is no appeal.' },
  { key: 'ncii', title: 'Non-consensual intimate images', severity: 'zero',
    text: 'Never share intimate or sexual images of someone without their consent, including fakes made to look like a real person. These are removed right away and the account is banned.' },
];

// Things we deliberately do NOT remove.
const FREE_EXPRESSION = [
  'Opinions, including unpopular, controversial or offensive-to-some ones.',
  'Criticism of people, companies, governments and ideas, including Feedessa.',
  'Political, religious and cultural views of every kind.',
  'Satire, parody and jokes that are clearly labeled or obvious.',
];

const REPORT_REASONS = [
  { key: 'fraud', label: 'Scam or fraud' },
  { key: 'impersonation', label: 'Fake account or impersonation' },
  { key: 'spam', label: 'Spam' },
  { key: 'harassment', label: 'Harassment or threats' },
  { key: 'doxxing', label: 'Shares private information' },
  { key: 'illegal', label: 'Illegal content' },
  { key: 'csam', label: 'Involves a minor sexually' },
  { key: 'ncii', label: 'Intimate image shared without consent' },
  { key: 'other', label: 'Something else' },
];
const RULE_KEYS = RULES.map((r) => r.key);
const REASON_KEYS = REPORT_REASONS.map((r) => r.key);

module.exports = { VERSION, SUMMARY, RULES, FREE_EXPRESSION, REPORT_REASONS, RULE_KEYS, REASON_KEYS };
