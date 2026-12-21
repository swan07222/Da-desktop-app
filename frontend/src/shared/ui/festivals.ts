import dates from './festivalDates.json';

// The same offline data ships in the website, desktop renderer and React Native app.
// Each painting has a Chinese title, English title, inscription and matching ink colour.
export const festivals = {
    newYear: ['元旦', 'New Year’s Day', '一元复始，万象更新', '#292449'],
    laba: ['腊八节', 'Laba Festival', '一碗腊八，年味渐浓', '#7f2835'],
    little: ['小年', 'Little New Year', '扫尘迎福，喜盼新春', '#982819'],
    eve: ['除夕', 'Lunar New Year’s Eve', '灯火可亲，家人团坐', '#522036'],
    spring: ['春节', 'Spring Festival', '新春大吉，万事如意', '#a31123'],
    lantern: ['元宵节', 'Lantern Festival', '灯火万家，月满人间', '#291c4d'],
    dragonHead: ['龙抬头', 'Longtaitou Festival', '二月二，春龙抬头', '#105951'],
    women: ['妇女节', 'Women’s Day', '自在生长，自在绽放', '#862741'],
    arbor: ['植树节', 'Tree Planting Day', '今日一株，来日成荫', '#155546'],
    qingming: ['清明', 'Qingming Festival', '春雨寄思，柳色青青', '#325755'],
    labour: ['劳动节', 'Labour Day', '致敬每一双勤劳的手', '#8c3127'],
    youth: ['青年节', 'Youth Day', '青春作翼，向远方去', '#105781'],
    children: ['儿童节', 'Children’s Day', '童心未泯，快乐常在', '#135c84'],
    boat: ['端午节', 'Dragon Boat Festival', '粽叶飘香，端午安康', '#105859'],
    qixi: ['七夕', 'Qixi Festival', '金风玉露，鹊桥相会', '#392155'],
    zhongyuan: ['中元节', 'Zhongyuan Festival', '一盏河灯，遥寄思念', '#1e354b'],
    teachers: ['教师节', 'Teachers’ Day', '春风化雨，桃李满园', '#174d42'],
    moon: ['中秋节', 'Mid-Autumn Festival', '月满中秋，人间团圆', '#192d55'],
    national: ['国庆节', 'National Day', '山河锦绣，国泰民安', '#992023'],
    ninth: ['重阳节', 'Double Ninth Festival', '登高望远，岁岁安康', '#77372c'],
    winter: ['冬至', 'Winter Solstice', '昼短情长，冬至安暖', '#224561'],
} as const;

export type Festival = keyof typeof festivals;
const fixed: Partial<Record<number, Festival>> = {
    101: 'newYear', 308: 'women', 312: 'arbor', 501: 'labour', 504: 'youth', 601: 'children', 910: 'teachers',
};
const day = 86400000;
const beijing = 8 * 3600000;

// Generated from the Hong Kong Observatory tables by tools/festivals/calendar.cjs.
// A lunar festival takes precedence during Golden Week and on other overlapping dates.
export function festivalAt(time: number): Festival | undefined {
    const date = new Date(time + beijing);
    const key = (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
    const calendar: Record<number, Record<number, string>> = dates;
    const event = calendar[date.getUTCFullYear()]?.[key];
    if (event && event in festivals) return event as Festival;
    return fixed[key] ?? (key >= 1001 && key <= 1007 ? 'national' : undefined);
}

// Schedule once per Beijing day. Resume events also handle sleeping devices and clock changes.
export function watchFestival(update: (event: Festival | undefined) => void) {
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
        clearTimeout(timer);
        const now = Date.now();
        update(festivalAt(now));
        timer = setTimeout(refresh, day - ((now + beijing) % day));
    };
    refresh();
    return { refresh, stop: () => clearTimeout(timer) };
}
