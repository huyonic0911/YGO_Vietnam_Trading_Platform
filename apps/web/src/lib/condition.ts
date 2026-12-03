/** Thang tình trạng thẻ 7 mức (mã, tên đầy đủ, màu hiển thị). Nguồn duy nhất cho form đăng bán, bộ lọc và nhãn. */
export const CONDITIONS = [
  { code: 'MT', name: 'Mint', color: '#12b5c4', text: '#ffffff' },
  { code: 'NM', name: 'Near Mint', color: '#22b573', text: '#ffffff' },
  { code: 'EX', name: 'Excellent', color: '#7d8a1f', text: '#ffffff' },
  { code: 'GD', name: 'Good', color: '#f7b500', text: '#000000' },
  { code: 'LP', name: 'Light Played', color: '#f58a1f', text: '#000000' },
  { code: 'PL', name: 'Played', color: '#e8707f', text: '#000000' },
  { code: 'PO', name: 'Poor', color: '#d9263c', text: '#ffffff' },
] as const;

export type ConditionCode = (typeof CONDITIONS)[number]['code'];
export const CONDITION_CODES = CONDITIONS.map((c) => c.code) as ConditionCode[];
export const conditionOf = (code: string) => CONDITIONS.find((c) => c.code === code);
