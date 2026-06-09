import LanguageSelector from '../landing/header/language-selector'
import Download from './download'
import Home from './home'
import Menu from './menu'
import NavBar from './nav-bar'

interface HeaderProps {
	devices: any
	drawingActive?: boolean
	onDrawClick?: () => void
	onVoiceClick?: () => void
	isListening?: boolean
}

export default function Header(props: HeaderProps) {
	return (
		<div className="items-top pointer-events-none fixed z-10 flex h-14 w-full justify-between gap-4 p-2">
			<Home />
			<NavBar devices={props.devices} />
			<div className="flex gap-2">
				{props.onVoiceClick && (
					<button
						onClick={props.onVoiceClick}
						title={props.isListening ? 'Listening...' : 'Voice Search'}
						className={`pointer-events-auto flex h-10 w-10 items-center justify-center rounded-full shadow-md transition-colors ${
							props.isListening
								? 'bg-red-500 hover:bg-red-600 text-white animate-pulse'
								: 'bg-white hover:bg-gray-100 text-gray-800'
						}`}
					>
						<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
							<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
							<path d="M19 10v2a7 7 0 0 1-14 0v-2" />
							<line x1="12" y1="19" x2="12" y2="23" />
							<line x1="8" y1="23" x2="16" y2="23" />
						</svg>
					</button>
				)}
				{props.onDrawClick && (
					<button
						onClick={props.onDrawClick}
						title={props.drawingActive ? 'Cancel Drawing' : 'Draw Area'}
						className={`pointer-events-auto flex h-10 w-10 items-center justify-center rounded-full shadow-md transition-colors ${
							props.drawingActive
								? 'bg-red-500 hover:bg-red-600 text-white'
								: 'bg-white hover:bg-gray-100 text-gray-800'
						}`}
					>
						{props.drawingActive ? (
							<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
								<line x1="18" y1="6" x2="6" y2="18" />
								<line x1="6" y1="6" x2="18" y2="18" />
							</svg>
						) : (
							<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
								<path d="M12 20h9" />
								<path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
							</svg>
						)}
					</button>
				)}
				<div className="pointer-events-auto flex h-10 w-16 items-center justify-center rounded-full bg-white shadow-md">
					<LanguageSelector />
				</div>
				<Download devices={props.devices} />
				<Menu />
			</div>
		</div>
	)
}