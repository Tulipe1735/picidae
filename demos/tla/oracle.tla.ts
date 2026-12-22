let count = 0
export const increment = () => { count = count < 2 ? count + 1 : count }
export const decrement = () => { count = count > 0 ? count - 1 : count }
export const bounded = () => count >= 0 && count <= 2
