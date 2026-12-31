## Projetos

Um projeto reúne todos os dados de uma exploração: áreas de cultivo, culturas, séries, colheitas e fornecedores. Pode trabalhar em vários projetos.

- Com o seletor de projetos da barra superior, abre outro projeto ou cria um com **Novo projeto**.
- Um projeto eliminado fica 30 dias na **Reciclagem** do seletor de projetos e pode ser restaurado até lá.

### Unidades

Em **Definições do projeto → Geral → Unidades**, um administrador escolhe **Métricas** (m, cm, m², kg) ou **Norte-americanas** (ft, pol., ft², lb). A escolha aplica-se a todas as pessoas do projeto e altera apenas a apresentação e a introdução, nenhum valor guardado. Um projeto criado com **Novo projeto** começa em unidades métricas, ou em norte-americanas se o idioma da aplicação for **English (US)**. Os ficheiros de importação e exportação continuam métricos. Este manual usa unidades métricas.

## Trabalhar em equipa

1. Abra o menu no canto superior direito e escolha **Definições do projeto**.
2. Em **Convidar alguém**, introduza o endereço de e-mail, escolha a função **Membro** ou **Administrador** e confirme com **Convidar**.
3. A pessoa convidada recebe um e-mail e junta-se ao projeto.

Cada pessoa no projeto tem a função **Membro** ou **Administrador**; há sempre pelo menos um administrador. As alterações de outras pessoas aparecem sem recarregar a página. Em **Funções e permissões**, na secção **Membros**, é possível abrir a comparação em qualquer momento:

- **Membro:** consulta, cria, edita e elimina dados correntes do projeto (áreas de cultivo, culturas, séries, colheitas, tarefas e fornecedores), gere épocas e o padrão de épocas, exporta os dados do projeto, consulta a lista de membros e o histórico de versões, e anula os próprios deslocamentos na vista gráfica.
- **Administrador:** tem todas as permissões de um membro e pode também editar definições do projeto (nome, termos regionais, moeda predefinida, unidades, dimensões predefinidas dos canteiros, planeamento de culturas, biblioteca de culturas), convidar pessoas, revogar convites, alterar a função de outros membros ou removê-los, restaurar versões anteriores a partir do histórico e eliminar ou restaurar o projeto no prazo de 30 dias.

A função **Administrador** aplica-se apenas a esse projeto — não à administração da plataforma, à moderação da biblioteca pública de culturas nem a tokens de API.

## Histórico de versões

Cada alteração é guardada e pode ser consultada. **Abrir histórico de versões** no menu do canto superior direito (`Alt` + `V`) mostra quem alterou o quê e quando, e restaura estados anteriores.

## Épocas

As séries pertencem sempre a uma época. As épocas regulares duram doze meses e começam no primeiro dia do mês definido no **padrão de épocas**, por exemplo a 1 de janeiro ou a 1 de outubro.

- O **seletor de épocas** na barra superior mostra a época ativa. Aí muda de época ou cria a seguinte.
- O padrão de épocas altera-se nas **Definições do projeto**. A alteração aplica-se apenas às épocas criadas depois.
- As datas de transplantação de uma série ficam dentro da sua época.

### Criar uma nova época

1. Abra o seletor de épocas e escolha a sugestão **Criar época …**.
2. Ative **Copiar os planos de cultivo** se quiser partir das séries da época anterior.
3. Confirme com **Criar**.

Se o padrão não continuar sem interrupção a partir da última época, escolha se mantém o intervalo ou a sobreposição, se cria uma época de transição ou se define o início.

Se uma época deste período tiver sido eliminada antes, **Criar** restaura-a com as respetivas séries. A caixa de diálogo indica quantas são e **Copiar os planos de cultivo** começa desativado. Se o ativar, as séries copiadas são acrescentadas.

### Copiar dados de uma época anterior

**Copiar dados** no menu de uma época copia séries de uma época anterior:

1. Escolha a **Época de origem**.
2. Opcional: **Usar datas efetivas no planeamento**. Onde falta uma data efetiva, é usada a data planeada anterior.
3. Verifique a **Pré-visualização**. Mostra quantas séries são acrescentadas e quais não cabem na época de destino. Na pré-visualização pode expandir as séries que perdem o posicionamento gráfico: cultura, canteiros e, se mudarem, área e número de plantas. O mesmo se aplica à pré-visualização ao criar uma época. As séries cuja área de cultivo não está disponível na época de destino são contadas à parte.
4. Se houver conflitos de rotação de culturas, escolha **Copiar sem canteiro**, **Copiar para os mesmos canteiros mesmo assim** ou **Não copiar**.

As séries perenes continuam e ficam na época de origem. Nas épocas seguintes os dados de planeamento ficam só de leitura (edite-os na época de origem), mas pode adicionar e editar notas e fotos diretamente.

Com a **rotação de parcelas** ativada, as parcelas de um grupo podem ter números diferentes de canteiros. Os canteiros são associados pela ordem configurada; os planos dos canteiros excedentes são copiados sem canteiro (área inalterada) e as plantações individuais neles não são copiadas. As disposições gráficas são mantidas inalteradas quando todas as partes cabem no canteiro de destino sem sobreposição.
