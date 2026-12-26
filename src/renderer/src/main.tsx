import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'
import { EmployeeWindow } from './views/EmployeeWindow'

// The small chat window of a digital employee loads with #employee=<id>.
const employee = /^#employee=([\w-]+)$/.exec(window.location.hash)?.[1]

createRoot(document.getElementById('root')!).render(<StrictMode>{employee ? <EmployeeWindow id={employee} /> : <App />}</StrictMode>)
