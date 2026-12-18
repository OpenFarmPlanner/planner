Os seus dados pertencem-lhe. Pode transferi-los a qualquer momento como folha de cálculo e importar culturas a partir de folhas de cálculo.

## Exportar tabelas

A maioria das páginas tem um botão **Exportar tabela** junto à tabela:

1. Escolha **Exportar tabela**.
2. Escolha o âmbito: **Vista atual (filtrada)** ou **Todos os registos desta tabela**.
3. Escolha o formato: OpenDocument (.ods), Excel (.xlsx) ou CSV.

Pode exportar, entre outros, séries, áreas de cultivo, explorações, culturas, colheitas, tarefas, fornecedores e as necessidades de sementes e de plantas de viveiro. Os cabeçalhos das colunas e as datas seguem o idioma da aplicação. O nome do ficheiro começa pelo nome do projeto e termina com a data da exportação.

## Exportar e importar áreas de cultivo

Na página **Áreas de cultivo**, pode exportar explorações, parcelas e canteiros em **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** ou **JSON**, e voltar a importá-los:

1. Escolha **Importar áreas de cultivo** junto à tabela (ou no menu da área de trabalho no telemóvel).
2. Se necessário, transfira um modelo com exemplos (**ODS**, **XLSX**, **CSV** ou **JSON**) e edite-o no LibreOffice, Excel ou num editor de texto.
3. Escolha o ficheiro. Explorações, parcelas e canteiros podem surgir em qualquer ordem; condições de local vazias mantêm-se herdadas.
4. A pré-visualização apresenta o projeto de destino, a época efetiva, as novas áreas, os registos inalterados ignorados e eventuais conflitos ou erros. Confirme com **Importar**.

As áreas existentes inalteradas são ignoradas; diferenças são apresentadas como conflitos e nunca substituídas. Uma importação concluída pode ser anulada num único passo através do **Histórico de versões**.

Um novo projeto traz uma exploração vazia com o nome do projeto. Se o ficheiro trouxer as suas próprias explorações e essa exploração nunca tiver sido utilizada, a pré-visualização mostra uma caixa de seleção (assinalada por predefinição): «A exploração vazia «…» será substituída pelas explorações do ficheiro.» Desassinale-a para manter a exploração. A substituição faz parte da importação e é anulada em conjunto com ela.

## Exportar e importar planos de cultivo

Na página **Planos de cultivo** pode exportar a vista atual, a época ativa ou todas as épocas em **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** ou **JSON**, e voltar a importá-las:

1. Escolha **Importar planos de cultivo** junto à tabela (ou diretamente no estado vazio).
2. Se precisar, transfira um modelo com exemplos (**ODS**, **XLSX**, **CSV** ou **JSON**) e edite-o no LibreOffice, Excel ou num editor de texto. Os cabeçalhos são reconhecidos em todos os idiomas suportados.
3. Escolha o ficheiro. Sem indicação de época, todas as linhas vão para a época ativa. Para importar várias épocas de uma só vez, use uma coluna **Época** ou uma folha por época (ver abaixo). As épocas em falta só são criadas após a sua confirmação explícita. Importe primeiro a **época mais antiga**.
4. Resolva culturas ou canteiros desconhecidos ou ambíguos diretamente na pré-visualização (escolher destino ou ignorar linhas); cada escolha aplica-se a todas as linhas com o mesmo valor de origem. Os erros bloqueiam apenas a respetiva linha.

### O que o ficheiro precisa

- **Por linha:** um canteiro (ou **ID canteiro**), uma cultura (ou **ID cultura**) e pelo menos uma data de sementeira/transplantação, prevista (**Data prevista de sementeira/transplantação**) ou real (**Data real de sementeira/transplantação**). Exploração, parcela, variedade, tipo de cultivo, área, quota do canteiro, datas de colheita e notas são opcionais.
- **Várias épocas, opção 1:** uma coluna **Época** com a época em cada linha.
- **Várias épocas, opção 2:** num livro ODS ou XLSX, uma folha por época, com o nome da época, por exemplo `2025` ou `2025/26`. O nome da folha só conta se o ficheiro não tiver coluna de época; as folhas com outro nome vão para a época ativa.
- **Formato da época:** o ano (`2025`), a designação de uma época existente ou, para épocas que atravessam a passagem de ano, `2025/26`, `2025-2026` ou `25/26`.
- **Formato da data:** `2025-05-10`, `10.05.2025`, `10/05/2025` (primeiro o dia) ou células de data verdadeiras. Qualquer outro texto de data é comunicado como erro de linha.

### Que linhas passam a histórico

O OpenFarmPlanner decide isto automaticamente, linha a linha; não há definição por época ou por linha. Uma linha é importada como histórico se se aplicar pelo menos uma destas condições:

1. A sua época já terminou.
2. Tem apenas datas reais, sem data prevista de sementeira/transplantação.
3. A data de sementeira/transplantação e o fim da colheita estão ambos no passado. Se o ficheiro não indicar o fim da colheita, este é estimado a partir da duração de crescimento e de colheita da cultura.

As linhas de histórico não geram **tarefas em aberto** nem **necessidades de sementes ou plantas jovens**, e os avisos de rotação ou capacidade ficam apenas como informação. As suas datas planeadas são guardadas como **datas reais** (sementeira, transplantação e colheita) e deixam de ser datas planeadas. Na tabela de planos de cultivo encontra-as, por isso, nas vistas **Reais** e **Reais ou planeadas**. Em **Planeadas**, as células de data dessas linhas ficam vazias mas assinaladas; passe o rato por cima, coloque o foco ou prima longamente para ver a data real registada. No telemóvel, o cartão mostra diretamente a data real. A pré-visualização da importação indica estas vistas no seu aviso.

**Culturas anteriores à primeira época:** uma linha só com datas reais, cuja data real de sementeira ou plantação é anterior à sua primeira época, é atribuída à primeira época e mantém a sua data. Uma época criada pela mesma importação também conta como primeira época; não é criada nenhuma época anterior para essa linha. A pré-visualização indica a época e o motivo. Se uma cultura perene já tiver ultrapassado a vida útil habitual, a pré-visualização também o indica; se ainda estiver no terreno, introduza a data de fim da cultura em **Detalhes da série** depois de importar. O resultado é a mesma série que obtém ao introduzir a linha com a sua data real na tabela. As linhas com uma data planeada fora da sua época continuam a ser erros.

Os duplicados (mesma época, cultura, canteiro e data de plantação) são ignorados. Uma importação confirmada pode ser anulada num único passo no **Histórico de versões**, incluindo as épocas criadas.

## Exportar culturas

Em **Culturas → Importar/Exportar** exporta a cultura atual ou todas as culturas:

- **Excel**, **OpenDocument** ou **CSV (.zip)** para editar numa folha de cálculo.
- **JSON** para trocar dados de culturas entre projetos sem perdas.

## Importar culturas

1. Abra **Culturas → Importar/Exportar** e escolha **Importar de ficheiro**.
2. Se necessário, transfira o modelo, substitua as linhas de exemplo e preencha-o no LibreOffice, no Excel ou noutra folha de cálculo.
3. Escolha o ficheiro. São suportados OpenDocument (.ods), Excel (.xlsx), CSV (.csv ou .zip) e JSON.
4. A pré-visualização mostra como cada valor foi interpretado. Depois, inicie a importação com **Iniciar importação**.

As linhas repetidas com o mesmo nome e variedade são ignoradas; conta apenas a primeira linha.

## Transferir todos os dados

Em **Definições da conta → Privacidade e exportação de dados**, **Transferir os meus dados** transfere uma cópia dos dados da conta, dos projetos e da biblioteca de culturas como ficheiro JSON.

## Interface de programação

O OpenFarmPlanner tem uma API documentada. Crie uma chave de acesso própria para scripts, automatizações e agentes de IA em **Definições da conta → Acesso à API**.

### Ligar clientes de IA externos através de MCP

É possível ligar clientes de IA externos compatíveis (como ChatGPT, Claude ou outros clientes MCP) a um único projeto através do ponto de acesso MCP remoto (`/api/mcp`). A autenticação utiliza OAuth 2.1 com consentimento explícito para um projeto e nível de permissões (**Leitura**, **Leitura e escrita** ou **Leitura, escrita e eliminação**); os clientes compatíveis também podem autenticar-se com um token de API de projeto.

Os dados do projeto selecionado são transferidos para o cliente de IA externo dentro das permissões concedidas. Os endereços de e-mail dos outros membros do projeto não fazem parte: os membros aparecem apenas com o nome. Qualquer ligação MCP ou token de API pode ser terminado de imediato em **Definições da conta → Acesso à API** com **Revogar**.

Com **Leitura e escrita**, um cliente ligado pode criar séries planeadas em épocas existentes, no máximo 50 de cada vez. Antes disso vê as mesmas verificações que vês ao planear: canteiros adequados com área livre, rotação de culturas e períodos. Se um canteiro estiver demasiado cheio, nada é criado; os avisos de rotação ou de período não bloqueiam. Nas séries planeadas pode alterar o canteiro, a data de plantação, as datas de colheita previstas, o tipo de cultivo, a área e as notas, desde que a série não tenha mudado desde que a leu; a área do canteiro é sempre verificada. As séries com trabalhos registados, plantas individuais ou uma área desenhada alteras tu. Um cliente não cria épocas, datas reais nem histórico, e não elimina séries. Cada chamada aparece no **Histórico de versões** como uma única entrada com o teu nome e a ligação (por exemplo «Por Martin através de Claude») e pode ser anulada aí num só passo.
