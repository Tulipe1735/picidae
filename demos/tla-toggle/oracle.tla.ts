let power = 'OFF'
export const turnOn = () => { power = power === 'OFF' ? 'ON' : power }
export const turnOff = () => { power = power === 'ON' ? 'OFF' : power }
export const validPower = () => power === 'OFF' || power === 'ON'
