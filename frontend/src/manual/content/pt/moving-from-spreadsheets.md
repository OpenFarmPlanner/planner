Se a sua exploração planeou até agora em folhas de cálculo, não precisa de voltar a digitar tudo à mão. Com o exemplo da **Horta Bachwiese**, este capítulo explica o que reunir primeiro, a ordem certa de importação e em que diferem os três fluxos de importação. O passo a passo completo está em [Importar e exportar](manual:import-and-export).

## O que reunir antes de migrar

Antes da primeira importação, Hanna junta três elementos das folhas de cálculo existentes da Horta Bachwiese:

- **Lista de áreas:** locais, parcelas e canteiros com largura, comprimento e ambiente de cultivo (ar livre, túnel, estufa).
- **Lista de culturas:** culturas e variedades com compassos, duração do cultivo, duração de viveiro e rendimentos esperados.
- **Épocas anteriores:** planos de cultivo passados (pelo menos dos últimos um a três anos) para que os alertas de rotação e a comparação de épocas funcionem logo desde o início.

## A ordem certa

Importe sempre os dados por esta ordem:

1. **Primeiro as áreas de cultivo:** canteiros e parcelas têm de existir antes de as séries apontarem para eles. Ver [Áreas de cultivo](manual:growing-areas).
2. **Depois as culturas:** importe culturas comuns a partir da [Biblioteca de culturas](manual:crops#biblioteca-de-culturas) ou importe o seu ficheiro em **As minhas culturas → Importar/Exportar**.
3. **Por fim os planos de cultivo — da época mais antiga para a mais recente:** comece pela época mais antiga (na Horta Bachwiese: primeiro 2024, depois 2025 e só depois a época atual), ou carregue um único ficheiro com coluna de época. Assim, a verificação de rotação reconhece imediatamente as famílias dos anos anteriores.

## Como diferem as três importações

As três áreas disponibilizam modelos para transferir e uma pré-visualização antes de guardar, mas tratam conflitos, duplicados e anulação de formas propositadamente diferentes:

- **Áreas de cultivo ([Exportar e importar áreas de cultivo](manual:import-and-export#exportar-e-importar-areas-de-cultivo)):** suporta ODS, XLSX, CSV e JSON; locais, parcelas e canteiros podem surgir em qualquer ordem e as condições vazias mantêm-se herdadas. A pré-visualização mostra o projeto de destino, a época efetiva, novas áreas, linhas inalteradas ignoradas e eventuais conflitos ou erros. Áreas existentes com diferenças são assinaladas como conflito e nunca substituídas. Uma importação confirmada pode ser anulada num só passo através do **Histórico do projeto**.
- **Culturas ([Importar culturas](manual:import-and-export#importar-culturas)):** suporta ODS, XLSX, CSV (`.csv` ou `.zip`) e JSON. A pré-visualização mostra como cada valor foi interpretado; confirma com **Iniciar importação**. Linhas duplicadas com o mesmo nome e variedade são ignoradas (conta apenas a primeira linha). Ao contrário das áreas e dos planos de cultivo, não existe uma anulação em bloco num só passo; pode editar ou eliminar culturas individuais ou consultar o [Histórico de versões](manual:projects-and-seasons#historico-de-versoes).
- **Planos de cultivo ([Exportar e importar planos de cultivo](manual:import-and-export#exportar-e-importar-planos-de-cultivo)):** suporta ODS, XLSX, CSV e JSON com cabeçalhos reconhecidos em todos os idiomas suportados. Sem coluna de época, todas as linhas entram na época ativa; com coluna de época, ficam agrupadas por época e as épocas em falta só são criadas após confirmação explícita. Culturas e canteiros desconhecidos ou ambíguos resolvem-se na pré-visualização por valor de origem (associar destino ou ignorar); os erros bloqueiam apenas a linha afetada. Linhas passadas (épocas concluídas ou apenas datas reais) entram como histórico **sem tarefas em aberto** nem **necessidades de sementes ou plantas jovens**. Entradas duplicadas (mesma época, cultura, canteiro e data de sementeira/transplantação) são ignoradas. Uma importação confirmada pode ser anulada num só passo no **Histórico do projeto**, incluindo épocas recém-criadas.

## Armadilhas comuns

- **Nomes inconsistentes:** uniformize previamente grafias como «Cenoura» e «Cenouras» ou «Canteiro 1» e «C1», ou associe-as corretamente na pré-visualização ao importar planos.
- **Larguras de canteiro em falta:** sem largura registada, a coluna **Metros de canteiro** fica vazia; inclua as larguras logo ao importar as áreas.
- **Importar a época atual antes do histórico:** traga também os anos anteriores; caso contrário, [Rotação de culturas e canteiros adequados](manual:planting-plans#rotacao-de-culturas-e-canteiros-adequados) não deteta famílias recentes.
- **Anos passados carregados como plano ativo:** importe anos concluídos na respetiva época passada ou com datas reais para evitar tarefas antigas em aberto ou necessidades de compra.
- **Ignorar a pré-visualização:** reveja sempre conflitos, linhas ignoradas e novas épocas antes de confirmar.
