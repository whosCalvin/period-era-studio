export interface FontOption {
  id: string;
  label: string;
  family: string;
  weight: number;
}

export const FONT_OPTIONS: FontOption[] = [
  {
    id: 'sys-sans',
    label: '黑体',
    family: "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', sans-serif",
    weight: 400,
  },
  {
    id: 'sys-medium',
    label: '中黑',
    family: "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', sans-serif",
    weight: 600,
  },
  {
    id: 'sys-heavy',
    label: '粗黑',
    family: "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', sans-serif",
    weight: 800,
  },
  {
    id: 'serif',
    label: '宋体',
    family: "'Songti SC', 'STSong', 'Noto Serif SC', Georgia, serif",
    weight: 600,
  },
];
