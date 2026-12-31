import { createRequire } from 'node:module';
import { defineConfig } from 'vitepress';
import { writeLlmsFiles } from './llms';

const require = createRequire(import.meta.url);
const repo = 'https://github.com/code-cfernandes/flowing';
const { version } = require('../../package.json') as { version: string };

/** Barra lateral da referência, gerada pelo TypeDoc (`pnpm api`). */
function apiSidebar() {
  try {
    return require('../referencia/api/typedoc-sidebar.json');
  } catch {
    return [];
  }
}

const description = 'Micro-framework HTTP para Node.js com decorators TC39 nativos, schema-first e seguro por padrão.';

/** Item do guia; `badge` (ex.: `'0.20'`) marca a página como novidade enquanto essa for a minor atual. */
interface GuideItem {
  text: string;
  link: string;
  badge?: string;
}

/** Grupos do guia, na ordem da barra lateral; também montam o llms.txt. */
const guideGroups: { text: string; items: GuideItem[] }[] = [
  {
    text: 'Começando',
    items: [
      { text: 'Introdução', link: '/guia/introducao' },
      { text: 'Instalação', link: '/guia/instalacao' },
      { text: 'Exemplos', link: '/guia/exemplos' },
      { text: 'Vindo do Express', link: '/guia/vindo-do-express' },
    ],
  },
  {
    text: 'Essencial',
    items: [
      { text: 'Rotas e composição', link: '/guia/rotas' },
      { text: 'Schemas', link: '/guia/schemas' },
      { text: 'Formatos de entrada', link: '/guia/entrada', badge: '0.25' },
      { text: 'Upload de arquivos', link: '/guia/uploads', badge: '0.25' },
      { text: 'Respostas e o ctx', link: '/guia/respostas' },
      { text: 'Middlewares e guards', link: '/guia/middlewares-e-guards', badge: '0.22' },
      { text: 'Erros', link: '/guia/erros', badge: '0.23' },
    ],
  },
  {
    text: 'Recursos',
    items: [
      { text: 'Estáticos e streaming', link: '/guia/estaticos-e-streaming', badge: '0.23' },
      { text: 'Hooks de ciclo de vida', link: '/guia/hooks', badge: '0.23' },
      { text: 'OpenAPI e /docs', link: '/guia/openapi' },
      { text: 'Logs e request id', link: '/guia/logs' },
      { text: 'Observabilidade', link: '/guia/observabilidade' },
    ],
  },
  {
    text: 'Produção',
    items: [
      { text: 'Segurança', link: '/guia/seguranca', badge: '0.25' },
      { text: 'Ciclo de vida, testes e HTTPS', link: '/guia/ciclo-de-vida', badge: '0.21' },
      { text: 'Deploy', link: '/guia/deploy', badge: '0.23' },
    ],
  },
];

/** `0.20` para `0.20.1`: o selo de novidade só vale enquanto a minor do pacote for a mesma. */
const minor = version.split('.').slice(0, 2).join('.');

/** Barra lateral do guia: os itens com `badge` da minor atual ganham o selo "Novo" (some sozinho na minor seguinte). */
const guideSidebar = guideGroups.map((group) => ({
  ...group,
  items: group.items.map(({ badge, ...item }) =>
    badge === minor ? { ...item, text: `${item.text} <span class="fl-new">Novo</span>` } : item,
  ),
}));

export default defineConfig({
  lang: 'pt-BR',
  title: 'FlowingTS',
  description,
  base: '/flowing/',
  cleanUrls: true,
  lastUpdated: true,
  // Documento interno (cita os IDs do backlog), mantido no repositório e fora do site.
  srcExclude: ['ARCHITECTURE.md'],
  // Números de linha nos blocos de código, como no protótipo da documentação.
  markdown: { lineNumbers: true },
  // llms.txt, llms-full.txt e uma cópia .md de cada página, para assistentes de IA.
  buildEnd: (site) =>
    writeLlmsFiles({
      site: 'https://code-cfernandes.github.io/flowing',
      title: 'FlowingTS',
      summary: description,
      srcDir: site.srcDir,
      outDir: site.outDir,
      groups: [...guideGroups, { text: 'Referência', items: [{ text: 'createApp(options)', link: '/referencia/create-app' }] }],
      optional: [{ text: 'API gerada do código (TypeDoc)', link: '/referencia/api/' }],
    }),
  head: [['link', { rel: 'icon', type: 'image/svg+xml', href: '/flowing/favicon.svg' }]],
  themeConfig: {
    logo: '/logo.svg',
    // O "TS" do nome entra pelo CSS (.VPNavBarTitle), em ciano, como no logotipo.
    siteTitle: 'Flowing',
    nav: [
      { text: 'Guia', link: '/guia/introducao', activeMatch: '/guia/' },
      { text: 'Referência', link: '/referencia/create-app', activeMatch: '/referencia/' },
      { text: 'Exemplos', link: '/guia/exemplos', activeMatch: '/guia/exemplos' },
      { text: 'Changelog', link: '/changelog' },
    ],
    // Lidos pelo card de versão da barra lateral (SidebarVersion.vue).
    version,
    repo,
    sidebar: {
      '/guia/': guideSidebar,
      '/referencia/': [
        {
          text: 'Referência',
          items: [
            { text: 'createApp(options)', link: '/referencia/create-app' },
            { text: 'Índice da API', link: '/referencia/api/' },
          ],
        },
        { text: 'API (gerada do código)', collapsed: false, items: apiSidebar() },
      ],
    },
    socialLinks: [{ icon: 'github', link: repo }],
    editLink: { pattern: `${repo}/edit/main/docs/:path`, text: 'Editar esta página no GitHub' },
    search: {
      provider: 'local',
      options: {
        translations: {
          button: { buttonText: 'Buscar na documentação…', buttonAriaLabel: 'Buscar na documentação' },
          modal: {
            noResultsText: 'Nenhum resultado para',
            resetButtonTitle: 'Limpar a busca',
            footer: { selectText: 'abrir', navigateText: 'navegar', closeText: 'fechar' },
          },
        },
      },
    },
    outline: { level: [2, 3], label: 'Nesta página' },
    docFooter: { prev: 'Anterior', next: 'Próxima' },
    lastUpdated: { text: 'Atualizado em' },
    returnToTopLabel: 'Voltar ao topo',
    sidebarMenuLabel: 'Menu',
    darkModeSwitchLabel: 'Tema',
    lightModeSwitchTitle: 'Tema claro',
    darkModeSwitchTitle: 'Tema escuro',
    notFound: { title: 'Página não encontrada', quote: 'O endereço pode ter mudado.', linkText: 'Voltar ao início' },
    footer: { message: 'Licença ISC.', copyright: 'Copyright © 2026 Caio Fernandes' },
  },
});
