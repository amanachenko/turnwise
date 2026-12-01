// `npm run icons`: writes build/icon.ico (exe and installer) and build/icon.png from src/main/app-icon.ts.
import { mkdirSync, writeFileSync } from 'node:fs'
import { appIconPng, encodeIco } from '../src/main/app-icon.ts'

mkdirSync('build', { recursive: true })
writeFileSync('build/icon.ico', encodeIco())
writeFileSync('build/icon.png', appIconPng(512))
console.log('wrote build/icon.ico and build/icon.png')
