export default {
    content: [
        './index.html',
        './src/**/*.{js,ts,jsx,tsx}',
        '../fotos.ui/src/**/*.{js,ts,jsx,tsx}',
    ],
    theme: {
        extend: {
            colors: {
                panel: 'var(--bg-secondary)',
                field: 'var(--bg-tertiary)',
                subtle: 'rgba(255, 255, 255, 0.04)',
                hover: 'rgba(255, 255, 255, 0.08)',
                active: 'rgba(233, 69, 96, 0.14)',
                ink: {
                    DEFAULT: 'var(--fg)',
                    secondary: 'rgba(238, 238, 238, 0.8)',
                    muted: 'var(--fg-muted)',
                    'on-accent': '#ffffff',
                },
                line: {
                    subtle: 'var(--border)',
                    DEFAULT: 'var(--border)',
                    strong: 'rgba(255, 255, 255, 0.22)',
                },
                accent: {
                    DEFAULT: 'var(--accent)',
                    hover: '#d63850',
                    border: 'rgba(233, 69, 96, 0.45)',
                },
                danger: {
                    DEFAULT: 'var(--danger-fg)',
                    hover: '#ffcccc',
                },
                success: '#4ade80',
            },
        },
    },
    plugins: [],
};
