import { useMediaQuery } from '@mantine/hooks'
import { AnimatePresence, motion } from 'framer-motion'
import { SearchIcon, XIcon } from 'lucide-react'
import { useState, useEffect, useRef, createContext } from 'react'
import { useTranslation } from 'react-i18next'
import { useMap } from 'react-map-gl/maplibre'
import NavbarHandler from './nav-bar-handler'
import FilterVisualization from '~/components/map/filter-visualization'
import { type Device } from '~/db/schema'

interface NavBarProps {
	devices: Device[]
}

export const NavbarContext = createContext({
	open: false,
	setOpen: (_open: boolean) => {},
})

export default function NavBar(props: NavBarProps) {
	const [open, setOpen] = useState(false)
	const inputRef = useRef<HTMLInputElement>(null)
	const [searchString, setSearchString] = useState('')
	const [showEasterEgg, setShowEasterEgg] = useState(false)

	const { osem: mapRef } = useMap()
	const { t } = useTranslation('search')

	useEffect(() => {
		if (mapRef) {
			mapRef.on('click', () => setOpen(false))
		}
	}, [mapRef])

	// register keyboard shortcuts
	useEffect(() => {
		const down = (e: KeyboardEvent) => {
			if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
				e.preventDefault()
				setOpen((prevState) => !prevState)
			}
			if (e.key === 'Escape') {
				e.preventDefault()
				setOpen(false)
			}
		}
		document.addEventListener('keydown', down)
		return () => document.removeEventListener('keydown', down)
	}, [])

	// focus input when opening
	useEffect(() => {
		if (open) {
			inputRef.current?.focus()
		} else {
			inputRef.current?.blur()
			setSearchString('')
		}
	}, [open])

	const isDesktop = useMediaQuery('(min-width: 768px)')

	return (
		<div className="pointer-events-auto relative w-full md:w-1/2">

			{/* Easter egg - In memory of Madalitso Ntila */}
			{showEasterEgg && (
				<div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black bg-opacity-90">
					<div className="text-center space-y-6 px-8">
						<div className="text-white text-5xl">✦</div>
						<h1 className="text-white text-3xl font-light tracking-widest">
							Madalitso Ntila
						</h1>
						<div className="w-16 h-px bg-white mx-auto opacity-40"></div>
						<p className="text-gray-300 text-base font-light leading-relaxed italic max-w-md">
							"Dear Madalitso, words fall short of what my heart holds.
							I am lost without you, but I carry you with me in everything
							I do — including this. I will keep going, until the day we meet again."
						</p>
						<div className="w-16 h-px bg-white mx-auto opacity-40"></div>
						<p className="text-gray-500 text-sm tracking-widest">— Ronald Ntila</p>
					</div>
				</div>
			)}

			<div className="absolute top-0 left-0 flex w-full flex-col gap-2">
				<div className="w-full rounded-2xl border border-gray-100 bg-white px-2 py-2 shadow-xl md:px-4 dark:bg-zinc-800 dark:text-zinc-200 dark:opacity-90 dark:ring-white dark:backdrop-blur-xs">
					<div className="flex w-full items-center gap-2 px-2 text-black md:gap-4 dark:text-zinc-200">
						<SearchIcon className="aspect-square h-6 dark:text-zinc-200" />
						<input
							ref={inputRef}
							placeholder={t('placeholder') || undefined}
							onFocus={() => setOpen(true)}
							onChange={(e) => {
								setSearchString(e.target.value)
								if (e.target.value.toLowerCase() === 'madalitso') {
									setShowEasterEgg(true)
									setTimeout(() => setShowEasterEgg(false), 8000)
								}
							}}
							className="h-fit w-full flex-1 border-none bg-white focus:border-none focus:ring-0 focus:outline-hidden dark:bg-zinc-800 dark:text-zinc-200"
							value={searchString}
						/>
						{!open && (
							<span className="hidden flex-none text-xs font-semibold text-gray-400 md:block">
								<kbd>ctrl</kbd> + <kbd>K</kbd>
							</span>
						)}
						{open && (
							<XIcon
								onClick={() => {
									setSearchString('')
									setOpen(false)
									inputRef.current?.blur()
								}}
								className="h-6"
							/>
						)}
					</div>
					<NavbarContext.Provider value={{ open, setOpen }}>
						<AnimatePresence>
							{open && (
								<motion.div
									className="overflow-hidden"
									initial={{ opacity: 0, height: 0 }}
									animate={{ opacity: 1, height: 'auto' }}
									exit={{ opacity: 0, height: 0 }}
								>
									<NavbarHandler
										devices={props.devices}
										searchString={searchString}
									/>
								</motion.div>
							)}
						</AnimatePresence>
					</NavbarContext.Provider>
				</div>
				{!open && isDesktop && (
					<div className="flex w-full items-center justify-center">
						<FilterVisualization />
					</div>
				)}
			</div>
		</div>
	)
}