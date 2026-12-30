# IOC Community

[Read in English](README.md)

Demonstração de um painel de infraestrutura e rede para empresas com várias unidades. Ele mostra quais unidades estão no ar, qual link cada uma usa, o que falhou e por quanto tempo.

> **Todos os dados são fictícios.** Unidades, aparelhos, operadoras, endereços e quedas vêm de um simulador. Os endereços pertencem às faixas reservadas para documentação (RFC 5737). O projeto foi escrito do zero e não contém código, telas, topologia ou configuração de nenhuma empresa.

![Painel no computador: seis unidades, linha do tempo de 30 minutos e alertas](docs/desktop.jpg)

## Problema

Quando uma unidade remota cai, quem cuida da rede precisa responder rápido: caiu tudo ou só o link principal? O reserva assumiu? É a unidade ou um aparelho? Desde quando? Alertas soltos por aparelho atrapalham, porque uma única queda de energia vira uma avalanche de avisos.

## O que a demonstração mostra

- **Unidades e links:** estado, link em uso, latência, perda e tráfego dos links principal e reserva.
- **Aparelhos:** roteadores, switches e pontos de acesso, com CPU, memória e tempo ligado.
- **Alertas:** abertos e encerrados, com gravidade e duração.
- **Histórico:** 30 minutos de latência, tráfego e disponibilidade.
- **Falhas provocadas:** botões para derrubar ou degradar um link ou desligar uma unidade por 45 s.

<img src="docs/mobile.jpg" alt="Painel no celular" width="280">

## Como rodar

Com Docker:

```bash
docker compose up --build
```

Sem Docker, com Node.js 22 ou mais novo (não há dependências para instalar):

```bash
npm start
```

Abra <http://localhost:8090>. O painel só aceita conexões do próprio computador.

| Variável | Uso |
| --- | --- |
| `PANEL_PORT` | Porta do painel no Docker (padrão 8090) |
| `PORT` | Porta do painel com `npm start` (padrão 8090) |
| `SIM_SEED` | Número que repete a mesma sequência de quedas |

## Arquitetura

```mermaid
flowchart LR
  N[Navegador] -->|a cada 5 s| P[Painel]
  P -->|REST, a cada 5 s| S[API simulada]
  subgraph interna [Rede interna do Docker]
    S
  end
```

| Parte | Papel |
| --- | --- |
| [`src/sim`](src/sim) | Mundo simulado e API no estilo RouterOS, uma rota base por aparelho |
| [`src/panel`](src/panel) | Coleta, regras de estado e alerta, API do painel |
| [`public`](public) | Tela em HTML, CSS e JavaScript, sem etapa de build |
| [`docs/openapi.json`](docs/openapi.json) | Contrato das duas APIs, verificado nos testes |

O painel não recebe a lista de quedas. Ele descobre tudo pelas leituras, como faria numa rede de verdade.

### Decisões

- **Um alerta por causa.** Se o roteador some, abre só o alerta da unidade. Os alertas de links e aparelhos ficam congelados até a comunicação voltar.
- **Duas leituras para confirmar.** Uma leitura ruim isolada muda o estado na tela, mas não abre alerta.
- **Falha de coleta não é queda.** Se a API simulada para ou recusa a credencial, a tela avisa que os dados estão velhos e mantém o último estado.
- **Tráfego calculado por contadores.** O RouterOS informa bytes acumulados. A taxa sai da diferença entre leituras, e um contador que volta a zero indica reinício.

### Limites

- A API imita só cinco consultas da REST do RouterOS v7: `system/identity`, `system/resource`, `interface`, `tool/netwatch` e `ip/route`. Não foi testada com um aparelho real.
- As quedas são muito mais frequentes que numa rede normal, para haver o que ver.
- O histórico fica na memória. Ao ligar, o simulador gera os 30 minutos anteriores.
- Não há login. A credencial `demo` só existe entre os dois serviços; não exponha o painel na internet assim.

## Testes

```bash
npm test
```

Cobrem o simulador, as regras de alerta, o contrato e o caminho completo de uma queda, da API até o painel.

---

MikroTik e RouterOS são marcas da Mikrotīkls SIA. Este projeto não tem vínculo com a empresa.

Licença [MIT](LICENSE).
