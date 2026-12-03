/** The parser's company industry and job title → Telecommut's 16 categories (moved from the old scripts/import.mjs). */
export const CATEGORY_MAP = [
  ['IT Services and IT Consulting', 1], ['Technology, Information and Internet', 1], ['Financial Services', 9], ['Software Development', 1],
  ['Advertising Services', 11], ['Spectator Sports', 16], ['Staffing and Recruiting', 14], ['Outsourcing and Offshoring Consulting', 16],
  ['Renewable Energy Equipment Manufacturing', 16], ['Hospitals and Health Care', 13], ['Wellness and Fitness Services', 13], ['Market Research', 11],
  ['Marketing Services', 11], ['Non-profit Organizations', 16], ['Investment Management', 9], ['Primary and Secondary Education', 12],
  ['Business Consulting and Services', 16], ['Human Resources Services', 14], ['Insurance', 9], ['Computer Networking Products', 1],
  ['Legal Services', 15], ['Technology, Information and Media', 1], ['Professional Training and Coaching', 12], ['Accounting', 9], ['Wholesale', 11],
];

/** A title keyword beats the industry; the first matching keyword in this order wins. */
export const POSITION_MAP = [
  ['Accounting', 9], ['Financ', 9], ['Administrative', 8], ['Business manag', 10], ['Writer', 6], ['Editor', 6], ['Support', 5],
  ['Customer Success', 5], ['Designer', 7], ['Multimedia', 7], ['3D', 7], ['Artist', 7], ['DevOps', 4], ['Sysadmin', 4],
  ['System Administrator', 4], ['Network Administrator', 4], ['Director', 10], ['Teacher', 12], ['Coach', 12], ['Medic', 13],
  ['Healthcare', 13], ['HR ', 14], ['Legal', 15], ['Lawyer', 15], ['Marketing', 11], ['Sales', 11], ['Social Media', 11],
  ['Account Executive', 11], ['Account Manager', 11], ['Product Manager', 2], ['Product Owner', 2], ['Project Manager', 3],
  ['Software', 1], ['Cyber', 1],
];

/** Parser database → the board's country row (countries.id) and currency. */
export const COUNTRIES = [
  { database: 'usa', currency: 'USD', id: 1 },
  { database: 'canada', currency: 'CAD', id: 2 },
];

export function resolveCategoryId(category, position) {
  let id = 16;
  const categoryText = String(category ?? '').toLowerCase();
  const positionText = String(position ?? '').toLowerCase();
  for (const [needle, value] of CATEGORY_MAP) {
    if (categoryText.includes(needle.toLowerCase())) {
      id = value;
      break;
    }
  }
  for (const [needle, value] of POSITION_MAP) {
    if (positionText.includes(needle.toLowerCase())) {
      id = value;
      break;
    }
  }
  return id;
}

export function normalizeContract(value) {
  if (!value) return 'full_time';
  const normalized = String(value).trim().toLowerCase().replaceAll('-', '_');
  if (normalized === 'contract' || normalized === 'freelance') return 'contractor';
  if (normalized === 'internship') return 'intern';
  if (!normalized || normalized === 'other') return 'full_time';
  return normalized;
}
