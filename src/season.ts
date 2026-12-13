// 季节配色：通常、紅葉（秋）、冬。树冠、草丛、地面、天空和光照一起切换。
export type Season = 'normal' | 'autumn' | 'winter';

export interface SeasonPalette {
  canopy: string[]; // 树冠的三种基色，每棵树按自己的变体取一种，再乘以个体色调
  tuft: string;
  pine: string; // 针叶树冠
  bush: string; // 灌木
  flower: string; // 野花
  litter: string; // 地面落叶/枯叶
  groundDark: string;
  groundLight: string;
  dirt: string; // 裸土斑块的颜色
  dirtAmount: number; // 裸土斑块的强度（0~1）
  sky: string; // 地平线颜色，同时作为雾色
  zenith: string; // 天顶颜色
  cloudCover: number; // 云量（0~1，越小云越多）
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
}

export const SEASONS: Record<Season, SeasonPalette> = {
  normal: {
    canopy: ['#4d7a3c', '#567f3e', '#466f38'],
    tuft: '#6f9a4a',
    pine: '#2f5a3a',
    bush: '#3f6b33',
    flower: '#f2e6a0',
    litter: '#7a6a3a',
    groundDark: '#55733a',
    groundLight: '#8aa35c',
    dirt: '#8a7152',
    dirtAmount: 0.7,
    sky: '#cfe0ea',
    zenith: '#2a66b5',
    cloudCover: 0.5,
    hemiSky: '#e6f2dc',
    hemiGround: '#4f6b35',
    hemiIntensity: 1.0
  },
  autumn: {
    canopy: ['#c9592b', '#d9962f', '#a8432a'],
    tuft: '#b3893f',
    pine: '#4a5a33',
    bush: '#8a6a2e',
    flower: '#f0b050',
    litter: '#a8542a',
    groundDark: '#7d6a3a',
    groundLight: '#b08f4c',
    dirt: '#8a6e44',
    dirtAmount: 0.5,
    sky: '#ead9b0',
    zenith: '#7e9fb4',
    cloudCover: 0.5,
    hemiSky: '#fff0d6',
    hemiGround: '#6a5836',
    hemiIntensity: 1.0
  },
  winter: {
    canopy: ['#8fa39c', '#9bb0a9', '#7f958e'],
    tuft: '#d6e2e3',
    pine: '#5f7a72',
    bush: '#7d9488',
    flower: '#f4f8fb',
    litter: '#b8c4c8',
    groundDark: '#dfe7ea',
    groundLight: '#f4f8f9',
    dirt: '#c9d3d8',
    dirtAmount: 0.25,
    sky: '#e1e9ee',
    zenith: '#9ab4c8',
    cloudCover: 0.42,
    hemiSky: '#f2f7ff',
    hemiGround: '#b9c6cc',
    hemiIntensity: 1.1
  }
};
