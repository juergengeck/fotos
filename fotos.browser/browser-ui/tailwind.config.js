export default {
    darkMode: 'class',
    content: [
        './index.html',
        './fotos-id.html',
        './src/**/*.{js,ts,jsx,tsx}',
        '../../fotos.ui/src/**/*.{js,ts,jsx,tsx}',
        '../../../one/packages/vger.ui/src/**/*.{js,ts,jsx,tsx}',
    ],
    theme: {
        extend: {
            fontFamily: {
                display: ['var(--font-display)'],
                sans: ['var(--font-body)'],
                mono: ['var(--font-mono)'],
            },
            colors: {
                canvas: 'rgb(var(--surface-canvas-rgb) / <alpha-value>)',
                panel: 'rgb(var(--surface-panel-rgb) / <alpha-value>)',
                card: 'rgb(var(--surface-card-rgb) / <alpha-value>)',
                elevated: 'rgb(var(--surface-elevated-rgb) / <alpha-value>)',
                field: 'rgb(var(--surface-input-rgb) / <alpha-value>)',
                subtle: 'var(--surface-subtle)',
                hover: 'var(--surface-hover)',
                active: 'var(--surface-active)',
                scrim: ({opacityValue}) =>
                    opacityValue === undefined
                        ? 'var(--surface-scrim)'
                        : `rgb(var(--surface-scrim-rgb) / ${opacityValue})`,
                'media-stage': 'rgb(var(--media-stage-rgb) / <alpha-value>)',
                'media-tile': 'rgb(var(--media-tile-rgb) / <alpha-value>)',
                ink: {
                    DEFAULT: 'rgb(var(--ink-primary-rgb) / <alpha-value>)',
                    secondary: 'rgb(var(--ink-secondary-rgb) / <alpha-value>)',
                    muted: 'rgb(var(--ink-muted-rgb) / <alpha-value>)',
                    'on-accent': 'rgb(var(--ink-on-accent-rgb) / <alpha-value>)',
                },
                line: {
                    subtle: 'var(--border-subtle)',
                    DEFAULT: 'rgb(var(--border-default-rgb) / <alpha-value>)',
                    strong: 'rgb(var(--border-strong-rgb) / <alpha-value>)',
                },
                'brand-mark': 'rgb(var(--brand-mark-rgb) / <alpha-value>)',
                surface: {
                    0: 'var(--surface-0)',
                    1: 'var(--surface-1)',
                    2: 'var(--surface-2)',
                    3: 'var(--surface-3)',
                    4: 'var(--surface-4)',
                },
                accent: {
                    DEFAULT: 'rgb(var(--accent-rgb) / <alpha-value>)',
                    hover: 'rgb(var(--accent-hover-rgb) / <alpha-value>)',
                    soft: 'var(--accent-soft)',
                    border: 'var(--accent-border)',
                },
                selected: {
                    DEFAULT: 'rgb(var(--selected-rgb) / <alpha-value>)',
                    strong: 'rgb(var(--selected-strong-rgb) / <alpha-value>)',
                    soft: 'var(--selected-soft)',
                },
                success: {
                    DEFAULT: 'rgb(var(--success-rgb) / <alpha-value>)',
                    soft: 'var(--success-soft)',
                },
                warning: {
                    DEFAULT: 'rgb(var(--warning-rgb) / <alpha-value>)',
                    soft: 'var(--warning-soft)',
                },
                info: {
                    DEFAULT: 'rgb(var(--info-rgb) / <alpha-value>)',
                    soft: 'var(--info-soft)',
                },
                danger: {
                    DEFAULT: 'rgb(var(--danger-rgb) / <alpha-value>)',
                    hover: 'rgb(var(--danger-hover-rgb) / <alpha-value>)',
                    soft: 'var(--danger-soft)',
                    border: 'var(--danger-border)',
                    fg: 'rgb(var(--danger-fg-rgb) / <alpha-value>)',
                },
                // Bridge for embedded @vger/vger.ui components
                background: 'hsl(var(--background))',
                foreground: 'hsl(var(--foreground))',
                border: 'hsl(var(--border))',
                input: 'hsl(var(--input))',
                ring: 'hsl(var(--ring))',
                primary: {
                    DEFAULT: 'hsl(var(--primary))',
                    foreground: 'hsl(var(--primary-foreground))',
                },
                secondary: {
                    DEFAULT: 'hsl(var(--secondary))',
                    foreground: 'hsl(var(--secondary-foreground))',
                },
                muted: {
                    DEFAULT: 'hsl(var(--muted))',
                    foreground: 'hsl(var(--muted-foreground))',
                },
                destructive: {
                    DEFAULT: 'hsl(var(--destructive))',
                    foreground: 'hsl(var(--destructive-foreground))',
                },
            },
            boxShadow: {
                card: 'var(--shadow-card)',
                float: 'var(--shadow-float)',
            },
            transitionDuration: {
                fast: '150ms',
                normal: '250ms',
            },
        },
    },
    plugins: [],
};
